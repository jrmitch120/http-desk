//! Update import (ADR-0019), as a user meets it: generate an OpenAPI import, edit its
//! Request files as text, change the specification, update, and read the files.
//!
//! This slice leaves an existing request as it is ("yours wins"); the three-way merge
//! comes on top of the same plan and apply steps.

use std::collections::BTreeMap;

use httpdesk_core::env::{EnvVar, Environment, EnvironmentSet};
use httpdesk_core::openapi::update::{self, ImportFile, ImportRecord, UpdateChoices, UpdateInput, UpdatePlan};
use httpdesk_core::openapi::*;
use httpdesk_core::*;

/// An OpenAPI import's folder as the app keeps it on disk, with the workspace's environments.
#[derive(Default)]
struct Folder {
    files: BTreeMap<String, String>,
    record: Option<ImportRecord>,
    environments: EnvironmentSet,
}

const SOURCE: &str = "specs/shop.yaml";

impl Folder {
    /// Generate (or Replace): the generated files and the record, as the app writes them.
    fn generate(spec: &str, options: &GenerateOptions) -> Folder {
        let mut folder = Folder::default();
        folder.replace(spec, options);
        folder
    }

    fn replace(&mut self, spec: &str, options: &GenerateOptions) {
        let doc = OpenApiDoc::parse(spec, None).expect("the spec parses");
        let mut output = doc.generate(options);
        // As the app's Replace does: the environments keep the names the import gave them.
        if let Some(old) = &self.record {
            update::keep_recorded_names(&mut output.environments, old, options.base_url_variable_name());
        }
        for f in &output.files {
            self.files.insert(f.relative_path.clone(), try_serialize(&f.file).unwrap());
        }
        for e in &output.environments {
            e.merge_into(&mut self.environments);
        }
        self.record = Some(ImportRecord::of_generation(&doc, options, SOURCE, &output));
    }

    fn input(&self) -> Vec<ImportFile> {
        self.files.iter().map(|(name, text)| ImportFile { name: name.clone(), text: text.clone() }).collect()
    }

    /// What the wizard shows for this folder with `spec` loaded.
    fn status(&self, spec: &str) -> Option<update::ImportStatus> {
        let doc = OpenApiDoc::parse(spec, None).expect("the spec parses");
        update::status(&doc, self.record.as_ref(), &self.input())
    }

    /// The plan of an update with the operations the wizard has picked by default.
    fn plan(&self, spec: &str) -> UpdatePlan {
        let status = self.status(spec).expect("the folder holds an import");
        let picked: Vec<String> = status.picked.iter().chain(&status.new).cloned().collect();
        self.plan_picking(spec, &picked.iter().map(String::as_str).collect::<Vec<_>>())
    }

    fn plan_picking(&self, spec: &str, picked: &[&str]) -> UpdatePlan {
        self.plan_with(spec, picked, |_| {})
    }

    /// The plan of an update with the wizard's options changed by `change`.
    fn plan_with(&self, spec: &str, picked: &[&str], change: impl FnOnce(&mut GenerateOptions)) -> UpdatePlan {
        let doc = OpenApiDoc::parse(spec, None).expect("the spec parses");
        let recorded = self.record.as_ref().map(|r| r.options.clone()).unwrap_or_default();
        let mut options = GenerateOptions { operation_ids: picked.iter().map(|p| p.to_string()).collect(), ..recorded };
        change(&mut options);
        update::plan(&UpdateInput {
            doc: &doc,
            options: &options,
            source: SOURCE,
            record: self.record.as_ref(),
            files: &self.input(),
            environments: &self.environments,
        })
    }

    /// Update import, confirmed: the plan applied and written.
    fn update(&mut self, spec: &str) -> UpdatePlan {
        let plan = self.plan(spec);
        self.write(&plan);
        plan
    }

    /// Update import with the options changed in the wizard.
    fn update_with(&mut self, spec: &str, change: impl FnOnce(&mut GenerateOptions)) -> UpdatePlan {
        let status = self.status(spec).expect("the folder holds an import");
        let picked: Vec<String> = status.picked.iter().chain(&status.new).cloned().collect();
        let plan = self.plan_with(spec, &picked.iter().map(String::as_str).collect::<Vec<_>>(), change);
        self.write(&plan);
        plan
    }

    fn update_picking(&mut self, spec: &str, picked: &[&str]) -> UpdatePlan {
        let plan = self.plan_picking(spec, picked);
        self.write(&plan);
        plan
    }

    fn write(&mut self, plan: &UpdatePlan) {
        self.write_choosing(plan, &UpdateChoices::default());
    }

    /// Update import, confirmed with `choices` made in the review step.
    fn write_choosing(&mut self, plan: &UpdatePlan, choices: &UpdateChoices) {
        let outcome = plan.apply(choices);
        for f in &outcome.files {
            self.files.insert(f.name.clone(), f.text.clone());
        }
        outcome.write_environments(&mut self.environments);
        self.record = Some(outcome.record);
    }

    fn text(&self, name: &str) -> &str {
        self.files.get(name).unwrap_or_else(|| panic!("no {name} among {:?}", self.files.keys()))
    }

    /// The user edits a file as text.
    fn edit(&mut self, name: &str, from: &str, to: &str) {
        let text = self.text(name).to_string();
        assert!(text.contains(from), "{name} has no {from:?}:\n{text}");
        self.files.insert(name.to_string(), text.replacen(from, to, 1));
    }

    /// The `# @name`s in a file, in order.
    fn names(&self, name: &str) -> Vec<String> {
        parse(self.text(name)).requests.iter().filter_map(|r| r.request_name().map(str::to_string)).collect()
    }

    /// One request's block, as written in the file.
    fn block(&self, file: &str, name: &str) -> String {
        let parsed = parse(self.text(file));
        let req = parsed.requests.iter().find(|r| r.request_name() == Some(name));
        req.unwrap_or_else(|| panic!("no {name} in {file}")).raw.clone().unwrap()
    }

    /// The user edits a request in the app: the file is saved with the request changed.
    fn rewrite(&mut self, file: &str, name: &str, change: impl FnOnce(&mut Request)) {
        let mut parsed = parse(self.text(file));
        let req = parsed.requests.iter_mut().find(|r| r.request_name() == Some(name));
        change(req.unwrap_or_else(|| panic!("no {name} in {file}")));
        self.files.insert(file.to_string(), serialize(&parsed));
    }

    /// The conflicts of a plan, each as its id, what the user has and what the spec has.
    fn conflicts(plan: &UpdatePlan) -> Vec<(&str, &str, &str)> {
        plan.conflicts.iter().map(|c| (c.id.as_str(), c.mine.as_str(), c.spec.as_str())).collect()
    }

    fn base_names(&self) -> Vec<&str> {
        self.record.as_ref().unwrap().base.requests.iter().map(|r| r.name.as_str()).collect()
    }
}

/// A small specification: `operations` is YAML for its `paths`.
fn spec(version: &str, paths: &str) -> String {
    format!(
        "openapi: 3.0.3\ninfo: {{title: Shop, version: '{version}'}}\nservers: [{{url: 'https://api.shop.dev'}}]\npaths:\n{paths}"
    )
}

const LIST_ITEMS: &str = "  /items:\n    get:\n      operationId: listItems\n      summary: List items\n      tags: [items]\n      parameters:\n        - {name: limit, in: query, schema: {type: integer, example: 20}}\n      responses: {'200': {description: ok}}\n";
const GET_ITEM: &str = "  /items/{itemId}:\n    get:\n      operationId: getItem\n      summary: Get an item\n      tags: [items]\n      parameters:\n        - {name: itemId, in: path, required: true, schema: {type: integer, example: 7}}\n      responses: {'200': {description: ok}}\n";
const DELETE_ITEM: &str = "    delete:\n      operationId: deleteItem\n      summary: Delete an item\n      tags: [items]\n      parameters:\n        - {name: itemId, in: path, required: true, schema: {type: integer, example: 7}}\n      responses: {'204': {description: gone}}\n";
const GET_ORDER: &str = "  /orders/{orderId}:\n    get:\n      operationId: getOrder\n      summary: Get an order\n      tags: [orders]\n      parameters:\n        - {name: orderId, in: path, required: true, schema: {type: integer, example: 3}}\n      responses: {'200': {description: ok}}\n";
/// One operation with a bit of everything: query parameters (one repeated), headers, a body.
const SEARCH: &str = "  /search:\n    post:\n      operationId: search\n      summary: Search\n      description: Finds items.\n      tags: [items]\n      parameters:\n        - {name: q, in: query, required: true, description: What to find, schema: {type: string, example: shoes}}\n        - {name: limit, in: query, schema: {type: integer, example: 20}}\n        - {name: tag, in: query, schema: {type: array, items: {type: string}, example: [a, b]}}\n        - {name: X-Trace, in: header, required: true, schema: {type: string, default: trace-1}}\n        - {name: X-Debug, in: header, schema: {type: string, example: '0'}}\n      requestBody:\n        content:\n          application/json:\n            schema: {type: object, properties: {name: {type: string, example: Rex}}}\n      responses: {'200': {description: ok}}\n";

fn v1() -> String {
    spec("1", &[LIST_ITEMS, GET_ITEM, GET_ORDER].concat())
}

fn generated() -> Folder {
    Folder::generate(&v1(), &GenerateOptions::default())
}

// ---------------------------------------------------------------- the record

#[test]
fn generating_records_the_import_with_each_request_as_generated() {
    let folder = generated();
    let record = folder.record.as_ref().unwrap();

    assert_eq!(record.version, 1);
    assert_eq!((record.source.as_str(), record.title.as_str(), record.spec_version.as_str()), (SOURCE, "Shop", "1"));
    assert_eq!(record.options.grouping, Grouping::Tag);
    assert_eq!(record.operations, ["listItems", "getItem", "getOrder"]);
    let base: Vec<_> = record.base.requests.iter().map(|r| (r.name.as_str(), r.file.as_str())).collect();
    assert_eq!(base, [("listItems", "items.http"), ("getItem", "items.http"), ("getOrder", "orders.http")]);
    assert_eq!(record.base.requests[1].text, "### Get an item\n# @name getItem\nGET {{baseUrl}}/items/{{itemId}}\n");
    let items = &record.base.files[0];
    assert_eq!(
        (items.name.as_str(), items.header.as_slice()),
        ("items.http", &["# Generated by HttpDesk from \"Shop\" 1".to_string()][..])
    );
    assert_eq!(items.variables, [Variable { name: "itemId".into(), value: "7".into() }]);
}

#[test]
fn the_record_is_json_that_reads_back_as_written() {
    let record = generated().record.unwrap();
    let json = record.to_json();
    assert!(json.starts_with("{\n  \"version\": 1,\n  \"source\": \"specs/shop.yaml\","), "{json}");
    assert_eq!(ImportRecord::parse(&json).unwrap(), record);

    let newer = json.replacen("\"version\": 1", "\"version\": 99", 1);
    let refused = ImportRecord::parse(&newer).unwrap_err().to_string();
    assert!(refused.contains("newer version of HttpDesk"), "{refused}");
}

#[test]
fn the_spec_source_is_recorded_relative_to_the_workspace_when_inside_it() {
    use std::path::Path;
    let root = Path::new("/work/api");
    assert_eq!(update::recorded_source("/work/api/specs/shop.yaml", root), "specs/shop.yaml");
    assert_eq!(update::recorded_source("https://shop.dev/openapi.json", root), "https://shop.dev/openapi.json");
    assert_eq!(update::recorded_source("/elsewhere/shop.yaml", root), "/elsewhere/shop.yaml");

    // With the platform's separators (`/work/api\specs\shop.yaml` on Windows).
    let shop = root.join("specs").join("shop.yaml");
    assert_eq!(update::resolve_source("specs/shop.yaml", root), shop.to_string_lossy());
    assert_eq!(update::resolve_source("https://shop.dev/openapi.json", root), "https://shop.dev/openapi.json");
    assert_eq!(update::resolve_source("/elsewhere/shop.yaml", root), "/elsewhere/shop.yaml");
}

// ---------------------------------------------------------------- the wizard's start

#[test]
fn a_folder_with_no_import_has_no_status() {
    let mut folder = Folder::default();
    assert_eq!(folder.status(&v1()), None);
    folder.files.insert("mine.http".into(), "### Mine\nGET https://example.com\n".into());
    assert_eq!(folder.status(&v1()), None, "a Request file HttpDesk didn't generate is no import");
}

#[test]
fn update_mode_starts_with_last_times_picks_and_marks_new_operations() {
    let v1 = spec("1", &[LIST_ITEMS, GET_ITEM, GET_ORDER].concat());
    let folder = Folder::generate(
        &v1,
        &GenerateOptions { operation_ids: vec!["listItems".into(), "getOrder".into()], ..Default::default() },
    );
    assert_eq!(folder.record.as_ref().unwrap().unpicked, ["getItem"]);

    let v2 = spec("2", &[LIST_ITEMS, GET_ITEM, DELETE_ITEM, GET_ORDER].concat());
    let status = folder.status(&v2).unwrap();
    assert!(status.recorded);
    assert_eq!((status.title.as_deref(), status.spec_version.as_deref()), (Some("Shop"), Some("1")));
    assert_eq!(status.source.as_deref(), Some(SOURCE));
    assert_eq!(status.picked, ["listItems", "getOrder"]);
    assert_eq!(status.new, ["deleteItem"], "getItem was left unpicked, so it isn't new");
}

#[test]
fn the_status_lists_the_imports_files_and_the_requests_a_replace_would_write_over() {
    let mut folder = generated();
    let status = folder.status(&v1()).unwrap();
    assert_eq!(status.files, ["items.http", "orders.http"]);
    assert_eq!(status.changed, [], "nothing is changed right after generating");

    // A request the user edited, and one the user added, are what a Replace loses.
    folder.edit("items.http", "GET {{baseUrl}}/items/{{itemId}}\n", "GET {{baseUrl}}/items/{{itemId}}\nX-Mine: 1\n");
    folder.edit("orders.http", "# @name getOrder\n", "# @name getOrder\n");
    let mine = format!("{}\n### My own\nGET https://example.com\n", folder.text("orders.http"));
    folder.files.insert("orders.http".into(), mine);
    let changed: Vec<_> = folder.status(&v1()).unwrap().changed.into_iter().map(|c| (c.title, c.file)).collect();
    assert_eq!(
        changed,
        [("Get an item".to_string(), "items.http".to_string()), ("My own".into(), "orders.http".into())]
    );

    // A file of the user's own in the folder isn't the import's.
    folder.files.insert("notes.http".into(), "### Note\nGET https://example.com\n".into());
    assert_eq!(folder.status(&v1()).unwrap().files, ["items.http", "orders.http"]);
}

#[test]
fn the_plan_names_each_request_it_reports_by_its_title() {
    let mut folder = generated();
    // The user retitles a request; the spec drops one and adds one.
    folder.edit("items.http", "### List items\n", "### All my items\n");
    let v2 = spec(
        "2",
        &[LIST_ITEMS, DELETE_ITEM.replace("    delete:", "  /items/{itemId}:\n    delete:").as_str(), GET_ORDER]
            .concat(),
    );

    let plan = folder.plan(&v2);

    assert_eq!(plan.titles.get("listItems").map(String::as_str), Some("All my items"), "as the user has it");
    assert_eq!(plan.titles.get("deleteItem").map(String::as_str), Some("Delete an item"), "as the spec generates it");
    assert_eq!(plan.titles.get("getItem").map(String::as_str), Some("Get an item"), "a removal, as in the folder");
}

// ---------------------------------------------------------------- operations added

#[test]
fn a_new_operation_is_appended_to_the_file_its_grouping_puts_it_in() {
    let mut folder = generated();
    let before = folder.text("items.http").to_string();
    let v2 = spec("2", &[LIST_ITEMS, GET_ITEM, DELETE_ITEM, GET_ORDER].concat());

    let plan = folder.update(&v2);

    assert_eq!(
        plan.added.iter().map(|a| (a.name.as_str(), a.file.as_str())).collect::<Vec<_>>(),
        [("deleteItem", "items.http")]
    );
    assert_eq!(
        plan.files.iter().map(|f| (f.name.as_str(), f.created)).collect::<Vec<_>>(),
        [("items.http", false), ("orders.http", false)],
        "orders.http only for its \"Generated by\" line"
    );
    let before = before.replace("\"Shop\" 1", "\"Shop\" 2");
    let after = folder.text("items.http");
    assert_eq!(
        after,
        format!("{before}\n### Delete an item\n# @name deleteItem\nDELETE {{{{baseUrl}}}}/items/{{{{itemId}}}}\n"),
        "what was there is kept, and the new request follows it"
    );
    assert_eq!(folder.base_names(), ["listItems", "getItem", "deleteItem", "getOrder"]);
    assert_eq!(folder.record.as_ref().unwrap().spec_version, "2");
}

#[test]
fn a_new_operation_of_a_new_group_gets_a_new_file_with_its_variables() {
    let mut folder = Folder::generate(&spec("1", LIST_ITEMS), &GenerateOptions::default());
    let v2 = spec("2", &[LIST_ITEMS, GET_ORDER].concat());

    let plan = folder.update(&v2);

    assert_eq!(
        plan.files.iter().map(|f| (f.name.as_str(), f.created)).collect::<Vec<_>>(),
        [("items.http", false), ("orders.http", true)]
    );
    assert_eq!(
        folder.text("orders.http"),
        "# Generated by HttpDesk from \"Shop\" 2\n@orderId = 3\n\n### Get an order\n# @name getOrder\nGET {{baseUrl}}/orders/{{orderId}}\n"
    );
}

#[test]
fn an_added_request_brings_the_file_variable_it_reads() {
    let mut folder = Folder::generate(&spec("1", LIST_ITEMS), &GenerateOptions::default());
    folder.update(&spec("2", &[LIST_ITEMS, GET_ITEM].concat()));
    assert!(
        folder.text("items.http").starts_with("# Generated by HttpDesk from \"Shop\" 2\n@itemId = 7\n"),
        "{}",
        folder.text("items.http")
    );

    // A variable the import already wrote isn't written again once the user has removed it.
    folder.edit("items.http", "@itemId = 7\n", "");
    folder.update(&spec("3", &[LIST_ITEMS, GET_ITEM, DELETE_ITEM].concat()));
    assert!(!folder.text("items.http").contains("@itemId"), "{}", folder.text("items.http"));
    assert_eq!(folder.names("items.http"), ["listItems", "getItem", "deleteItem"]);
}

#[test]
fn an_update_with_nothing_to_do_writes_no_file() {
    let folder = generated();
    let plan = folder.plan(&v1());
    assert_eq!(plan.files, []);
    assert!(plan.added.is_empty() && plan.removals.is_empty() && plan.kept.is_empty() && plan.environments.is_empty());
    assert_eq!(&plan.apply(&UpdateChoices::default()).record, folder.record.as_ref().unwrap());
}

#[test]
fn an_operation_left_unpicked_stays_unpicked() {
    let mut folder = Folder::generate(
        &v1(),
        &GenerateOptions { operation_ids: vec!["listItems".into(), "getOrder".into()], ..Default::default() },
    );
    let plan = folder.update(&spec("2", &[LIST_ITEMS, GET_ITEM, GET_ORDER].concat()));
    assert_eq!(plan.added, []);
    assert_eq!(folder.names("items.http"), ["listItems"]);
    assert_eq!(folder.record.as_ref().unwrap().unpicked, ["getItem"]);
}

// ---------------------------------------------------------------- existing requests: the merge

fn searching() -> Folder {
    Folder::generate(&spec("1", SEARCH), &GenerateOptions::default())
}

#[test]
fn turning_a_parameter_on_is_one_switch_change_and_the_specs_new_value_still_lands() {
    let mut folder = generated();
    folder.edit("items.http", "GET {{baseUrl}}/items\n#~ &limit=20", "GET {{baseUrl}}/items?limit=20");
    let v2 = v1().replace("example: 20", "example: 50");

    let plan = folder.update(&v2);

    assert_eq!(plan.updated, ["listItems"]);
    assert_eq!(plan.conflicts, []);
    assert_eq!(
        folder.block("items.http", "listItems").trim_end(),
        "### List items\n# @name listItems\nGET {{baseUrl}}/items?limit=50"
    );
    let base = &folder.record.as_ref().unwrap().base.requests[0];
    assert!(base.text.contains("#~ &limit=50"), "the base is now what the spec generates: {}", base.text);
}

#[test]
fn a_header_turned_off_keeps_its_switch_and_takes_the_specs_new_value() {
    let mut folder = searching();
    folder.edit("items.http", "\nX-Trace: trace-1", "\n#~ X-Trace: trace-1");

    let plan = folder.update(&spec("2", &SEARCH.replace("default: trace-1", "default: trace-2")));

    assert_eq!((plan.updated.as_slice(), plan.conflicts.len()), (&["search".to_string()][..], 0));
    let text = folder.text("items.http");
    assert!(text.contains("\n#~ X-Trace: trace-2\n"), "{text}");
    assert!(text.contains("# @header X-Trace: Required. Default: trace-2.\n"), "its description is the spec's: {text}");
}

#[test]
fn turning_on_a_parameter_the_spec_now_makes_required_is_not_a_conflict() {
    let mut folder = searching();
    folder.edit("items.http", "/search?q=shoes\n#~ &limit=20", "/search?q=shoes&limit=20");
    let required = SEARCH.replace("{name: limit, in: query,", "{name: limit, in: query, required: true,");

    let plan = folder.update(&spec("2", &required));

    assert_eq!(plan.conflicts, []);
    let text = folder.text("items.http");
    assert!(text.contains("POST {{baseUrl}}/search?q=shoes&limit=20\n"), "{text}");
    // And nothing is left to merge: the next update changes nothing.
    assert_eq!(folder.plan(&spec("2", &required)).files, []);
}

#[test]
fn the_same_change_on_both_sides_is_not_a_conflict() {
    let mut folder = generated();
    folder.edit("items.http", "#~ &limit=20", "#~ &limit=50");

    let plan = folder.update(&v1().replace("example: 20", "example: 50"));

    assert_eq!((plan.conflicts.len(), plan.updated.len(), plan.kept.len(), plan.files.len()), (0, 0, 0, 0));
}

#[test]
fn repeated_names_match_by_their_position_among_their_namesakes() {
    let mut folder = searching();
    // The second `tag` is the user's: on, with a value of their own.
    folder.edit("items.http", "/search?q=shoes\n", "/search?q=shoes&tag=z\n");
    folder.edit("items.http", "#~ &tag=b\n", "");
    assert!(folder.text("items.http").contains("?q=shoes&tag=z\n#~ &limit=20\n#~ &tag=a\n"));

    // The spec changes the first `tag`, and has a third.
    let plan = folder.update(&spec("2", &SEARCH.replace("example: [a, b]", "example: [x, b, c]")));

    assert_eq!(plan.conflicts, []);
    insta::assert_snapshot!("update_repeated_names", folder.text("items.http"));
}

#[test]
fn a_names_list_changed_on_both_sides_is_a_conflict_kept_as_mine() {
    let mut folder = searching();
    folder.edit("items.http", "#~ &tag=b\n", "#~ &tag=b\n#~ &tag=mine\n");
    let before = folder.text("items.http").to_string();

    let plan = folder.update(&spec("1", &SEARCH.replace("example: [a, b]", "example: [a]")));

    assert_eq!(
        Folder::conflicts(&plan),
        [("search/query:tag/list", "tag=a (off)\ntag=b (off)\ntag=mine (off)", "tag=a (off)")]
    );
    assert_eq!(folder.text("items.http"), before);
}

#[test]
fn the_users_order_is_kept_and_new_items_go_after_the_item_before_them_in_the_generated_order() {
    let mut folder = searching();
    // The user's order: `tag`s before `limit`, `X-Debug` first among the headers.
    folder.edit("items.http", "#~ &limit=20\n#~ &tag=a\n#~ &tag=b\n", "#~ &tag=a\n#~ &tag=b\n#~ &limit=20\n");
    folder.edit(
        "items.http",
        "Content-Type: application/json\nX-Trace: trace-1\n#~ X-Debug: 0\n",
        "#~ X-Debug: 0\nContent-Type: application/json\nX-Trace: trace-1\n",
    );
    let reordered = folder.text("items.http").to_string();
    assert_eq!(folder.plan(&spec("1", SEARCH)).files, [], "reordering is not a change");

    // New in the spec: `sort` before every parameter, `offset` after `limit`, `X-New` after `X-Trace`.
    let v2 = SEARCH
        .replace(
            "        - {name: q,",
            "        - {name: sort, in: query, schema: {type: string, example: name}}\n        - {name: q,",
        )
        .replace(
            "        - {name: tag,",
            "        - {name: offset, in: query, schema: {type: integer, example: 0}}\n        - {name: tag,",
        )
        .replace(
            "        - {name: X-Debug,",
            "        - {name: X-New, in: header, schema: {type: string, example: n}}\n        - {name: X-Debug,",
        );
    let plan = folder.update(&spec("1", &v2));

    assert_eq!((plan.updated.as_slice(), plan.conflicts.len()), (&["search".to_string()][..], 0));
    let text = folder.text("items.http");
    assert_ne!(text, reordered);
    insta::assert_snapshot!("update_order_and_new_items", text);
}

#[test]
fn an_item_the_spec_drops_goes_unless_the_user_changed_it() {
    let mut folder = searching();
    folder.edit("items.http", "#~ &limit=20", "#~ &limit=5");
    let dropped = SEARCH
        .replace("        - {name: limit, in: query, schema: {type: integer, example: 20}}\n", "")
        .replace("        - {name: X-Debug, in: header, schema: {type: string, example: '0'}}\n", "");

    let plan = folder.update(&spec("1", &dropped));

    assert_eq!(Folder::conflicts(&plan), [("search/query:limit/removed", "limit=5 (off)", "")]);
    let text = folder.text("items.http");
    assert!(text.contains("#~ &limit=5\n"), "changed by the user, so kept: {text}");
    assert!(!text.contains("X-Debug"), "unchanged, so it goes with the spec's: {text}");
}

#[test]
fn edited_file_variables_are_kept_and_new_ones_are_added() {
    let mut folder = Folder::generate(&spec("1", &[GET_ITEM, GET_ORDER].concat()), &GenerateOptions::default());
    folder.edit("items.http", "@itemId = 7", "@itemId = 1234\n@mine = 1");
    // The spec has a new example for the order's id, and a new path parameter.
    let v2 = [GET_ITEM, GET_ORDER].concat().replace("example: 3", "example: 4").replace(
        "  /items/{itemId}:\n    get:\n      operationId: getItem\n      summary: Get an item\n      tags: [items]\n      parameters:\n",
        "  /shops/{shopId}/items/{itemId}:\n    get:\n      operationId: getItem\n      summary: Get an item\n      tags: [items]\n      parameters:\n        - {name: shopId, in: path, required: true, schema: {type: integer, example: 1}}\n",
    );

    let plan = folder.update(&spec("2", &v2));

    assert_eq!(plan.conflicts, []);
    assert_eq!(
        folder.text("items.http"),
        "# Generated by HttpDesk from \"Shop\" 2\n@itemId = 1234\n@mine = 1\n@shopId = 1\n\n### Get an item\n# @name getItem\nGET {{baseUrl}}/shops/{{shopId}}/items/{{itemId}}\n"
    );
    assert!(folder.text("orders.http").contains("@orderId = 4\n"), "a value the user left alone takes the spec's");
    let items = &folder.record.as_ref().unwrap().base.files[0];
    assert_eq!(items.header, ["# Generated by HttpDesk from \"Shop\" 2"]);
    assert_eq!(
        items.variables.iter().map(|v| v.value.as_str()).collect::<Vec<_>>(),
        ["1", "7"],
        "the base is the spec's"
    );
}

#[test]
fn a_file_variable_changed_on_both_sides_is_a_conflict_kept_as_mine() {
    let mut folder = generated();
    folder.edit("items.http", "@itemId = 7", "@itemId = 1234");

    let plan = folder.update(&v1().replace("example: 7", "example: 8"));

    let conflict = &plan.conflicts[0];
    assert_eq!(
        (conflict.id.as_str(), conflict.request.as_deref(), conflict.file.as_str()),
        ("items.http/variable:itemId", None, "items.http")
    );
    assert_eq!(
        (conflict.part.as_str(), conflict.mine.as_str(), conflict.spec.as_str()),
        ("Variable `@itemId`", "1234", "8")
    );
    assert_eq!(plan.files, []);
}

#[test]
fn the_request_line_takes_the_specs_change_unless_the_user_edited_it() {
    let moved = v1().replace("  /items:\n", "  /v2/items:\n");

    let mut folder = generated();
    folder.edit("items.http", "#~ &limit=20", "#~ &limit=5");
    let plan = folder.update(&moved);
    assert_eq!(plan.updated, ["listItems"]);
    assert_eq!(
        folder.block("items.http", "listItems").trim_end(),
        "### List items\n# @name listItems\nGET {{baseUrl}}/v2/items\n#~ &limit=5"
    );

    let mut folder = generated();
    folder.edit("items.http", "GET {{baseUrl}}/items\n", "GET {{baseUrl}}/my/items\n");
    let plan = folder.update(&moved);
    assert_eq!(
        Folder::conflicts(&plan),
        [("listItems/request-line", "GET {{baseUrl}}/my/items", "GET {{baseUrl}}/v2/items")]
    );
    assert!(folder.text("items.http").contains("GET {{baseUrl}}/my/items\n"));
}

#[test]
fn conflicts_are_kept_as_mine_and_counted_and_not_reported_again() {
    let mut folder = generated();
    folder.edit("items.http", "GET {{baseUrl}}/items\n#~ &limit=20", "GET {{baseUrl}}/items?limit=5");
    let mine = folder.text("items.http").to_string();
    let v2 = v1().replace("example: 20", "example: 50");

    let plan = folder.plan(&v2);

    assert_eq!(plan.conflicts.len(), 1);
    let conflict = &plan.conflicts[0];
    assert_eq!(conflict.id, "listItems/query:limit/value");
    assert_eq!((conflict.request.as_deref(), conflict.file.as_str()), (Some("listItems"), "items.http"));
    assert_eq!(
        (conflict.part.as_str(), conflict.mine.as_str(), conflict.spec.as_str()),
        ("Query parameter `limit`: value", "5", "50")
    );
    assert_eq!((plan.kept.as_slice(), plan.updated.len()), (&["listItems".to_string()][..], 0));
    assert_eq!(plan.files, [], "kept as mine: nothing is rewritten");

    folder.write(&plan);
    assert_eq!(folder.text("items.http"), mine);
    // The choice is made: the base is the spec's, so the next update has nothing to ask.
    let again = folder.plan(&v2);
    assert_eq!((again.conflicts.len(), again.files.len()), (0, 0));
    assert_eq!(again.kept, ["listItems"], "it still isn't what the spec generates");
}

#[test]
fn a_conflict_takes_the_specs_part_when_the_choices_say_so() {
    let mut folder = generated();
    folder.edit("items.http", "GET {{baseUrl}}/items\n#~ &limit=20", "GET {{baseUrl}}/items?limit=5");
    let plan = folder.plan(&v1().replace("example: 20", "example: 50"));

    let choices = UpdateChoices { take_spec: vec!["listItems/query:limit/value".into()], ..Default::default() };
    let outcome = plan.apply(&choices);

    assert_eq!(outcome.files.len(), 1);
    assert!(outcome.files[0].text.contains("GET {{baseUrl}}/items?limit=50\n"), "{}", outcome.files[0].text);
    // What the update reports doing follows the choice: the request is updated, not kept as mine.
    assert_eq!((outcome.updated.as_slice(), outcome.kept.len()), (&["listItems".to_string()][..], 0));
}

#[test]
fn bodies_descriptions_and_scripts_take_the_side_that_changed_them() {
    let v2 = SEARCH.replace("example: Rex", "example: Bello").replace("Finds items.", "Finds items, fast.");

    // Only the spec changed them: the spec's. The user's script is the user's.
    let mut folder = searching();
    folder.edit(
        "items.http",
        "  \"name\": \"Rex\"\n}\n",
        "  \"name\": \"Rex\"\n}\n\n> {% client.log(response.status) %}\n",
    );
    let plan = folder.update(&spec("1", &v2));
    assert_eq!((plan.updated.as_slice(), plan.conflicts.len()), (&["search".to_string()][..], 0));
    insta::assert_snapshot!("update_body_and_description_from_the_spec", folder.text("items.http"));

    // Only the user changed them: the user's, untouched.
    let mut folder = searching();
    folder.edit("items.http", "\"Rex\"", "\"Mine\"");
    folder.edit("items.http", "# Finds items.", "# Finds my items.\n# Really.");
    let mine = folder.text("items.http").to_string();
    let plan = folder.update(&spec("1", &SEARCH.replace("example: 20", "example: 50")));
    assert_eq!(plan.conflicts, []);
    assert_eq!(folder.text("items.http"), mine.replace("#~ &limit=20", "#~ &limit=50"));

    // Both changed them: a conflict on each part, kept as mine.
    let mut folder = searching();
    folder.edit("items.http", "\"Rex\"", "\"Mine\"");
    folder.edit("items.http", "# Finds items.", "# Finds my items.");
    let mine = folder.text("items.http").to_string();
    let plan = folder.update(&spec("1", &v2));
    assert_eq!(
        Folder::conflicts(&plan),
        [
            ("search/description", "Finds my items.", "Finds items, fast."),
            ("search/body", "{\n  \"name\": \"Mine\"\n}", "{\n  \"name\": \"Bello\"\n}"),
        ]
    );
    assert_eq!(folder.text("items.http"), mine);
}

// ---------------------------------------------------------------- line by line: bodies, descriptions, scripts

#[test]
fn an_edited_example_value_and_a_field_the_spec_added_both_land() {
    let mut folder = searching();
    folder.edit("items.http", "\"Rex\"", "\"Mine\"");
    let v2 = SEARCH.replace("example: Rex}", "example: Rex}, age: {type: integer, example: 3}");

    let plan = folder.update(&spec("1", &v2));

    assert_eq!((plan.updated.as_slice(), plan.conflicts.len()), (&["search".to_string()][..], 0));
    insta::assert_snapshot!("update_body_line_merge", folder.text("items.http"));
}

#[test]
fn a_note_the_user_added_to_a_description_survives_a_changed_spec_description() {
    let mut folder = searching();
    folder.edit("items.http", "# Finds items.\n", "# Finds items.\n# Needs a login on staging.\n");

    let plan = folder.update(&spec("1", &SEARCH.replace("Finds items.", "Finds items, fast.")));

    assert_eq!(plan.conflicts, []);
    assert!(
        folder
            .text("items.http")
            .contains("### Search\n# Finds items, fast.\n# Needs a login on staging.\n# @name search\n"),
        "{}",
        folder.text("items.http")
    );
}

#[test]
fn scripts_the_user_added_survive_an_update() {
    let mut folder = searching();
    folder.edit(
        "items.http",
        "POST {{baseUrl}}/search",
        "< {%\n  request.variables.set(\"q\", \"boots\");\n%}\nPOST {{baseUrl}}/search",
    );
    folder.edit(
        "items.http",
        "  \"name\": \"Rex\"\n}\n",
        "  \"name\": \"Rex\"\n}\n\n> {%\n  client.log(response.status);\n%}\n",
    );

    let plan =
        folder.update(&spec("1", &SEARCH.replace("example: Rex}", "example: Rex}, age: {type: integer, example: 3}")));

    assert_eq!((plan.updated.as_slice(), plan.conflicts.len()), (&["search".to_string()][..], 0));
    insta::assert_snapshot!("update_scripts_survive", folder.text("items.http"));
}

#[test]
fn overlapping_line_edits_are_one_conflict_and_the_rest_lands_either_way() {
    let v1 = SEARCH.replace("example: Rex}", "example: Rex}, tag: {type: string, example: t1}");
    let mut folder = Folder::generate(&spec("1", &v1), &GenerateOptions::default());
    folder.edit("items.http", "\"Rex\"", "\"Mine\"");
    folder.edit("items.http", "\"t1\"", "\"t2\"");
    // The spec renames the example on the user's line, and adds a field.
    let v2 = v1
        .replace("example: Rex", "example: Bello")
        .replace("example: t1}", "example: t1}, age: {type: integer, example: 3}");

    let plan = folder.plan(&spec("1", &v2));

    let kept = "{\n  \"name\": \"Mine\",\n  \"tag\": \"t2\",\n  \"age\": 3\n}";
    let taken = "{\n  \"name\": \"Bello\",\n  \"tag\": \"t2\",\n  \"age\": 3\n}";
    assert_eq!(Folder::conflicts(&plan), [("search/body", kept, taken)]);
    // Kept as mine by default, the spec's other change in it.
    folder.write(&plan);
    assert!(folder.text("items.http").contains(kept), "{}", folder.text("items.http"));
    // Taking the spec's settles the overlap the spec's way; the user's other line stays.
    let outcome = plan.apply(&UpdateChoices { take_spec: vec!["search/body".into()], ..Default::default() });
    assert!(outcome.files[0].text.contains(taken), "{}", outcome.files[0].text);
}

#[test]
fn a_section_or_a_body_turned_off_stays_off() {
    let mut folder = searching();
    folder.rewrite("items.http", "search", |r| {
        r.headers.enabled = false;
        r.body.enabled = false;
    });

    let plan =
        folder.update(&spec("1", &SEARCH.replace("default: trace-1", "default: trace-2").replace("Rex", "Bello")));

    assert_eq!(plan.conflicts, []);
    let merged = parse(folder.text("items.http")).requests.remove(0);
    assert!(!merged.headers.enabled && !merged.body.enabled, "{}", folder.text("items.http"));
    assert_eq!(merged.header("X-Trace").map(|h| h.value.as_str()), Some("trace-2"));
    assert!(merged.body.text.contains("Bello"), "{}", folder.text("items.http"));
}

#[test]
fn an_import_nobody_changed_merges_to_itself() {
    let options = GenerateOptions { auth_configurations: true, ..Default::default() };
    for fixture in
        [include_str!("fixtures/openapi/petstore-3.0.yaml"), include_str!("fixtures/openapi/library-3.1.json")]
    {
        let folder = Folder::generate(fixture, &options);
        let plan = folder.plan(fixture);
        assert_eq!(plan.files, []);
        assert_eq!((plan.updated.len(), plan.kept.len(), plan.conflicts.len()), (0, 0, 0));
    }
}

#[test]
fn a_spec_change_lands_among_the_users_edits_of_a_petstore_request() {
    let petstore = include_str!("fixtures/openapi/petstore-3.0.yaml");
    let mut folder = Folder::generate(petstore, &GenerateOptions::default());
    // The user turns `limit` on with a value of their own, turns a header off, adds a
    // header and a handler, and sets the pet they work with.
    folder.edit("pet.http", "/pets?status=available\n#~ &limit=20\n", "/pets?status=available&limit=5\n");
    folder.edit(
        "pet.http",
        "\nX-Trace: trace-1\n",
        "\n#~ X-Trace: trace-1\nX-Mine: 1\n\n> {% client.global.set(\"pets\", response.body) %}\n",
    );
    folder.edit("pet.http", "@petId = 42", "@petId = 7");
    // The spec has a new default for the header, and now pages by `offset` too.
    let v2 = petstore.replace("trace-1", "trace-9").replace(
        "        - name: limit\n          in: query\n",
        "        - name: offset\n          in: query\n          schema: {type: integer, example: 0}\n        - name: limit\n          in: query\n",
    );
    assert_ne!(v2.matches("name: offset").count(), 0, "the fixture has the parameter list this test edits");

    let plan = folder.update(&v2);

    assert_eq!((plan.updated.as_slice(), plan.conflicts.len()), (&["listPets".to_string()][..], 0));
    insta::assert_snapshot!("update_petstore_pet", folder.text("pet.http"));
}

#[test]
fn only_a_request_the_merge_changes_is_rewritten_in_the_usual_layout() {
    let mut folder = generated();
    // Both requests are laid out the user's way, and the user has things of their own.
    let mine = "# Generated by HttpDesk from \"Shop\" 1\n\n# ids\n@itemId   =   42\n\n\n\
        ###    List items   \n# @name listItems\n# @no-redirect\nGET   {{baseUrl}}/items\n    ?limit=20\nX-Mine:    1\n\n\n\n\
        ### Mine\nPOST {{baseUrl}}/mine\n\n{ \"a\":1 }\n\n\n\
        ###    Get an item\n# @name getItem\nGET   {{baseUrl}}/items/{{itemId}}\nX-Mine:    1\n\n> {% client.log(1) %}\n\n\n\
        ###\n# closing notes";
    folder.files.insert("items.http".into(), mine.into());

    // The spec changes only `listItems`.
    let plan =
        folder.update(&spec("2", &[LIST_ITEMS, GET_ITEM, GET_ORDER].concat().replace("example: 20", "example: 50")));

    assert_eq!(plan.updated, ["listItems"]);
    assert_eq!(plan.kept, ["getItem"]);
    let after = folder.text("items.http");
    let (head, rest) = mine.split_once("###    List items").unwrap();
    let (_, rest) = rest.split_once("### Mine").unwrap();
    assert!(after.starts_with(&head.replace("\"Shop\" 1", "\"Shop\" 2")), "the head keeps its layout: {after}");
    assert!(after.ends_with(&format!("### Mine{rest}")), "every other request is kept byte for byte: {after}");
    insta::assert_snapshot!("update_rewrites_only_the_merged_request", after);
}

#[test]
fn requests_no_step_changes_keep_their_bytes_and_so_does_everything_around_them() {
    let mut folder = generated();
    // Edits as a user makes them in a text editor: odd spacing, a comment block between
    // requests, a request of their own, text after the last request.
    let mine = "# Generated by HttpDesk from \"Shop\" 1\n# my notes\n@itemId   =   42\n@token = abc\n\n\n\
        ###    List items   \n# @name listItems\nGET   {{baseUrl}}/items\n    ?limit=20\nX-Mine: 1\n\n\n\n\
        ### Mine\nPOST {{baseUrl}}/mine\n\n{ \"a\":1 }\n\n\
        ###\n# a comment block of its own\n\n\
        ### Get an item\n# @name getItem\nGET {{baseUrl}}/items/{{itemId}}\n\n> {% client.log(1) %}\n\n\
        ###\n# closing notes";
    folder.files.insert("items.http".into(), mine.into());
    let v2 = spec("2", &[LIST_ITEMS, GET_ITEM, DELETE_ITEM, GET_ORDER].concat());

    folder.update(&v2);

    // Only the "Generated by" line changes: it names the spec's new version.
    let mine = mine.replace("\"Shop\" 1", "\"Shop\" 2");
    let after = folder.text("items.http");
    assert_eq!(
        after,
        format!("{mine}\n\n### Delete an item\n# @name deleteItem\nDELETE {{{{baseUrl}}}}/items/{{{{itemId}}}}\n"),
        "every byte that was there still is, in place"
    );
}

#[test]
fn a_crlf_file_stays_crlf() {
    let mut folder = generated();
    let crlf = folder.text("items.http").replace('\n', "\r\n");
    folder.files.insert("items.http".into(), crlf.clone());

    folder.update(&spec("2", &[LIST_ITEMS, GET_ITEM, DELETE_ITEM, GET_ORDER].concat()));

    let after = folder.text("items.http");
    assert!(after.starts_with(&crlf.replace("\"Shop\" 1", "\"Shop\" 2")), "{after:?}");
    assert!(
        after.ends_with("\r\n### Delete an item\r\n# @name deleteItem\r\nDELETE {{baseUrl}}/items/{{itemId}}\r\n"),
        "{after:?}"
    );
}

#[test]
fn a_request_the_user_added_or_renamed_is_theirs() {
    let mut folder = generated();
    // A fork: the generated request renamed, and edited.
    folder.edit("orders.http", "# @name getOrder", "# @name myOrder");
    folder.files.get_mut("orders.http").unwrap().push_str("\n### Mine\n# @name mine\nGET https://example.com/mine\n");
    let before = folder.text("orders.http").to_string();

    // The spec drops the order operation altogether.
    let plan = folder.update(&spec("2", &[LIST_ITEMS, GET_ITEM].concat()));

    assert_eq!(folder.text("orders.http"), before);
    assert_eq!(plan.removals, [], "getOrder has no request any more, and the others aren't the import's");
    assert_eq!(folder.base_names(), ["listItems", "getItem"]);
}

// ---------------------------------------------------------------- operations removed

#[test]
fn a_request_whose_operation_is_gone_is_removed_when_unedited_and_kept_when_edited() {
    let mut folder = generated();
    folder.edit("items.http", "GET {{baseUrl}}/items/{{itemId}}", "GET {{baseUrl}}/items/{{itemId}}\nX-Mine: 1");
    let mine = folder.block("items.http", "getItem");
    // listItems (unedited) and getItem (edited) both go.
    let v2 = spec("2", GET_ORDER);

    let plan = folder.update(&v2);

    let removals: Vec<_> = plan.removals.iter().map(|r| (r.name.as_str(), r.file.as_str(), r.edited)).collect();
    assert_eq!(removals, [("listItems", "items.http", false), ("getItem", "items.http", true)]);
    assert_eq!(folder.names("items.http"), ["getItem"]);
    assert_eq!(folder.block("items.http", "getItem"), mine);
    assert_eq!(
        folder.text("items.http"),
        format!("# Generated by HttpDesk from \"Shop\" 1\n@itemId = 7\n\n{mine}"),
        "the header and the kept request are as they were"
    );
    // Still the import's, so the next update reports it again.
    assert_eq!(folder.base_names(), ["getOrder", "getItem"]);
    let again = folder.update(&v2);
    assert_eq!(again.removals.iter().map(|r| (r.name.as_str(), r.edited)).collect::<Vec<_>>(), [("getItem", true)]);
    assert_eq!(again.files, []);
}

#[test]
fn an_edited_request_whose_operation_is_gone_is_removed_when_the_user_says_remove_anyway() {
    let mut folder = generated();
    folder.edit("items.http", "GET {{baseUrl}}/items/{{itemId}}", "GET {{baseUrl}}/items/{{itemId}}\nX-Mine: 1");
    folder.edit("items.http", "GET {{baseUrl}}/items\n", "GET {{baseUrl}}/items\nX-Mine: 2\n");
    let v2 = spec("2", GET_ORDER);
    let plan = folder.plan(&v2);
    let removals: Vec<_> = plan.removals.iter().map(|r| (r.name.as_str(), r.edited)).collect();
    assert_eq!(removals, [("listItems", true), ("getItem", true)]);

    // Only the one ticked goes; the other is kept, and still the import's.
    folder.write_choosing(&plan, &UpdateChoices { remove_anyway: vec!["getItem".into()], ..Default::default() });

    assert_eq!(folder.names("items.http"), ["listItems"]);
    assert_eq!(folder.base_names(), ["getOrder", "listItems"]);
    let again = folder.plan(&v2);
    assert_eq!(again.removals.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["listItems"]);
}

#[test]
fn remove_anyway_names_only_edited_removals_and_an_unedited_one_goes_regardless() {
    let mut folder = generated();
    let plan = folder.plan(&spec("2", GET_ORDER));
    assert!(plan.removals.iter().all(|r| !r.edited));

    folder.write_choosing(&plan, &UpdateChoices { remove_anyway: vec!["getOrder".into()], ..Default::default() });

    assert_eq!(folder.names("items.http"), Vec::<String>::new());
    assert_eq!(folder.names("orders.http"), ["getOrder"], "a request still in the spec isn't a removal");
}

#[test]
fn what_stood_above_a_removed_request_stays() {
    let mut folder = generated();
    folder.edit("items.http", "### Get an item", "###\n# notes about items\n\n### Get an item");

    folder.update(&spec("2", &[LIST_ITEMS, GET_ORDER].concat()));

    assert_eq!(
        folder.text("items.http"),
        "# Generated by HttpDesk from \"Shop\" 2\n@itemId = 7\n\n### List items\n# @name listItems\nGET {{baseUrl}}/items\n#~ &limit=20\n\n###\n# notes about items\n\n"
    );
}

#[test]
fn a_deleted_request_stays_deleted_until_its_operation_is_picked_again() {
    let mut folder = generated();
    let whole = folder.text("items.http").to_string();
    let get_item = folder.block("items.http", "getItem");
    folder.edit("items.http", &get_item, "");

    // The wizard no longer has it picked, and it isn't marked new.
    let status = folder.status(&v1()).unwrap();
    assert_eq!(
        (status.picked.as_slice(), status.new.is_empty()),
        (&["listItems".to_string(), "getOrder".to_string()][..], true)
    );
    let plan = folder.update(&v1());
    assert_eq!((plan.added.len(), plan.removals.len(), plan.files.len()), (0, 0, 0));
    assert_eq!(folder.names("items.http"), ["listItems"]);
    assert_eq!(folder.base_names(), ["listItems", "getOrder"]);
    assert_eq!(folder.record.as_ref().unwrap().unpicked, ["getItem"]);

    // And so on every later update, whatever the spec does.
    folder.update(&v1().replace("example: 7", "example: 8"));
    assert_eq!(folder.names("items.http"), ["listItems"]);

    // Picked again, it comes back.
    let plan = folder.update_picking(&v1(), &["listItems", "getItem", "getOrder"]);
    assert_eq!(plan.added.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["getItem"]);
    assert_eq!(folder.text("items.http").trim_end(), whole.trim_end());
}

#[test]
fn a_deleted_file_takes_its_requests_with_it() {
    let mut folder = generated();
    folder.files.remove("orders.http");

    let plan = folder.update(&v1());

    assert_eq!(plan.files, []);
    assert!(!folder.files.contains_key("orders.http"));
    assert_eq!(folder.base_names(), ["listItems", "getItem"]);
}

// ---------------------------------------------------------------- matching

#[test]
fn a_moved_request_and_a_renamed_file_are_still_matched() {
    let mut folder = generated();
    // getItem moves into a file of the user's, and orders.http is renamed.
    let get_item = folder.block("items.http", "getItem");
    folder.edit("items.http", &get_item, "");
    folder.files.insert("favourites.http".into(), format!("### Mine\nGET https://example.com\n\n{get_item}"));
    let orders = folder.files.remove("orders.http").unwrap();
    folder.files.insert("purchases.http".into(), orders);
    let before = folder.files.clone();

    let status = folder.status(&v1()).unwrap();
    assert_eq!(status.picked, ["listItems", "getItem", "getOrder"], "none of them reads as deleted");
    let plan = folder.update(&v1());

    assert_eq!((plan.added.len(), plan.removals.len(), plan.files.len()), (0, 0, 0));
    assert_eq!(folder.files, before);
    let base: Vec<_> =
        folder.record.as_ref().unwrap().base.requests.iter().map(|r| (r.name.as_str(), r.file.as_str())).collect();
    assert_eq!(base, [("listItems", "items.http"), ("getItem", "favourites.http"), ("getOrder", "purchases.http")]);

    // Their operations go: the unedited requests are removed where they now are.
    let plan = folder.update(&spec("2", LIST_ITEMS));
    let removals: Vec<_> = plan.removals.iter().map(|r| (r.name.as_str(), r.file.as_str(), r.edited)).collect();
    assert_eq!(removals, [("getItem", "favourites.http", false), ("getOrder", "purchases.http", false)]);
    assert_eq!(folder.text("favourites.http"), "### Mine\nGET https://example.com\n\n");
    assert_eq!(folder.names("purchases.http"), Vec::<String>::new());
}

#[test]
fn of_two_requests_with_one_name_the_copy_in_the_file_the_base_names_is_the_imports() {
    let mut folder = generated();
    // A scratch file sorted before the generated one holds a copy, edited.
    let copy = folder.block("items.http", "getItem").replace("/items/{{itemId}}", "/items/{{itemId}}?debug=1");
    folder.files.insert("a-scratch.http".into(), copy.clone());

    // The operation goes: the import's copy is unedited and removed, the scratch one is the user's.
    let plan = folder.update(&spec("2", &[LIST_ITEMS, GET_ORDER].concat()));

    let removals: Vec<_> = plan.removals.iter().map(|r| (r.name.as_str(), r.file.as_str(), r.edited)).collect();
    assert_eq!(removals, [("getItem", "items.http", false)]);
    assert_eq!(folder.names("items.http"), ["listItems"]);
    assert_eq!(folder.text("a-scratch.http"), copy);
}

#[test]
fn a_request_of_the_users_named_like_a_new_operation_isnt_taken_for_it() {
    let mut folder = generated();
    let scratch = "### Try deleting\n# @name deleteItem\nDELETE https://example.com/items/1\n";
    folder.files.insert("a-scratch.http".into(), scratch.into());

    let plan = folder.update(&spec("2", &[LIST_ITEMS, GET_ITEM, DELETE_ITEM, GET_ORDER].concat()));

    assert_eq!(
        plan.added.iter().map(|a| (a.name.as_str(), a.file.as_str())).collect::<Vec<_>>(),
        [("deleteItem", "items.http")]
    );
    assert_eq!(folder.names("items.http"), ["listItems", "getItem", "deleteItem"]);
    assert_eq!(folder.text("a-scratch.http"), scratch);
}

// ---------------------------------------------------------------- adoption

/// A folder as HttpDesk generated it before import records existed.
fn unrecorded() -> Folder {
    Folder { record: None, ..generated() }
}

#[test]
fn a_folder_generated_without_a_record_is_recognized_by_its_files() {
    let folder = unrecorded();
    let v2 = spec("2", &[LIST_ITEMS, GET_ITEM, DELETE_ITEM, GET_ORDER].concat());
    let status = folder.status(&v2).unwrap();
    assert!(!status.recorded);
    assert_eq!(status.title.as_deref(), Some("Shop"));
    assert_eq!(status.picked, ["listItems", "getItem", "getOrder"]);
    assert_eq!(status.new, ["deleteItem"]);
}

#[test]
fn adopting_a_folder_leaves_its_requests_alone_adds_new_operations_and_writes_the_record() {
    let mut folder = unrecorded();
    folder.edit("items.http", "GET {{baseUrl}}/items\n#~ &limit=20", "GET {{baseUrl}}/items?limit=5");
    let mine = folder.block("items.http", "listItems");
    let orders = folder.text("orders.http").to_string();
    // The spec adds an operation and drops getOrder.
    let v2 = spec("2", &[LIST_ITEMS, GET_ITEM, DELETE_ITEM].concat());

    let plan = folder.update(&v2);

    assert_eq!(plan.added.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["deleteItem"]);
    assert_eq!(plan.removals, [], "without a base nothing is removed");
    assert_eq!(folder.names("items.http"), ["listItems", "getItem", "deleteItem"]);
    assert_eq!(folder.block("items.http", "listItems"), mine);
    assert_eq!(folder.text("orders.http"), orders);

    let record = folder.record.as_ref().unwrap();
    assert_eq!((record.title.as_str(), record.spec_version.as_str(), record.source.as_str()), ("Shop", "2", SOURCE));
    assert_eq!(folder.base_names(), ["listItems", "getItem", "deleteItem"]);
    assert_eq!(record.base.requests[0].text, mine, "each existing request's current text is its base");
    assert_eq!(record.base.files[0].variables, [Variable { name: "itemId".into(), value: "7".into() }]);

    // From here on it is an import like any other: an unedited request whose operation goes is removed.
    let plan = folder.update(&spec("3", &[LIST_ITEMS, DELETE_ITEM].concat()));
    assert_eq!(plan.removals.iter().map(|r| (r.name.as_str(), r.edited)).collect::<Vec<_>>(), [("getItem", false)]);
    assert_eq!(folder.names("items.http"), ["listItems", "deleteItem"]);
}

// ---------------------------------------------------------------- environments

fn variables(set: &EnvironmentSet, env: &str) -> Vec<(String, String, bool)> {
    let env = set.environments.iter().find(|e| e.name == env).unwrap_or_else(|| panic!("no environment {env}"));
    env.variables.iter().map(|v| (v.name.clone(), v.value.clone(), v.secret)).collect()
}

const SECURED: &str =
    "components:\n  securitySchemes:\n    key: {type: apiKey, in: header, name: X-Api-Key}\nsecurity: [{key: []}]\n";

#[test]
fn an_update_adds_to_the_environments_and_never_changes_a_value() {
    let mut folder = generated();
    assert_eq!(variables(&folder.environments, "default"), [("baseUrl".into(), "https://api.shop.dev".into(), false)]);
    // The user points the environment at their own server.
    folder.environments.environments[0].variables[0].value = "http://localhost:8080".into();

    // The spec moves its server, adds a second one, and starts asking for an API key.
    let v2 = format!("{}{SECURED}", v1())
        .replace("servers: [{url: 'https://api.shop.dev'}]", "servers: [{url: 'https://api2.shop.dev', description: Production}, {url: 'https://staging.shop.dev', description: Staging}]");
    let plan = folder.plan(&v2);

    let additions: Vec<_> = plan
        .environments
        .iter()
        .map(|e| (e.name.as_str(), e.created, e.variables.join(","), e.secrets.join(",")))
        .collect();
    assert_eq!(
        additions,
        [
            ("production", true, "baseUrl".to_string(), "key".to_string()),
            ("staging", true, "baseUrl".to_string(), "key".to_string())
        ]
    );
    // Nothing is added before the plan is applied.
    assert_eq!(folder.environments.environments.len(), 1);

    folder.write(&plan);
    assert_eq!(variables(&folder.environments, "default"), [("baseUrl".into(), "http://localhost:8080".into(), false)]);
    assert_eq!(
        variables(&folder.environments, "staging"),
        [("baseUrl".into(), "https://staging.shop.dev".into(), false), ("key".into(), String::new(), true)]
    );
}

#[test]
fn a_changed_server_url_is_reported_and_changes_its_environment_only_when_ticked() {
    let moved = |v: &str| v.replace("https://api.shop.dev", "https://api2.shop.dev");
    let mut folder = generated();
    let plan = folder.plan(&moved(&v1()));

    let changes: Vec<_> = plan
        .server_urls
        .iter()
        .map(|c| (c.environment.as_str(), c.variable.as_str(), c.mine.as_str(), c.spec.as_str()))
        .collect();
    assert_eq!(changes, [("default", "baseUrl", "https://api.shop.dev", "https://api2.shop.dev")]);

    // Unticked: the environment keeps its value.
    let mut unticked = generated();
    unticked.write(&unticked.plan(&moved(&v1())));
    assert_eq!(
        variables(&unticked.environments, "default"),
        [("baseUrl".into(), "https://api.shop.dev".into(), false)]
    );
    assert_eq!(unticked.plan(&moved(&v1())).server_urls, [], "asked once");

    // Ticked: it takes the spec's.
    folder.write_choosing(&plan, &UpdateChoices { server_urls: vec!["default".into()], ..Default::default() });
    assert_eq!(variables(&folder.environments, "default"), [("baseUrl".into(), "https://api2.shop.dev".into(), false)]);
}

#[test]
fn a_server_url_change_shows_the_users_value_and_isnt_reported_when_it_already_matches() {
    let moved = v1().replace("https://api.shop.dev", "https://api2.shop.dev");
    let mut folder = generated();
    folder.environments.environments[0].variables[0].value = "http://localhost:8080".into();
    let mine: Vec<_> = folder.plan(&moved).server_urls.iter().map(|c| c.mine.clone()).collect();
    assert_eq!(mine, ["http://localhost:8080"]);

    folder.environments.environments[0].variables[0].value = "https://api2.shop.dev".into();
    assert_eq!(folder.plan(&moved).server_urls, []);

    // An environment the user removed has nothing to update.
    folder.environments.environments.clear();
    assert_eq!(folder.plan(&moved).server_urls, []);
}

#[test]
fn an_environment_the_user_removed_isnt_brought_back() {
    let mut folder = generated();
    folder.environments.environments.clear();
    folder.environments.environments.push(Environment {
        name: "local".into(),
        variables: vec![EnvVar { name: "baseUrl".into(), value: "http://localhost".into(), ..Default::default() }],
        ..Default::default()
    });

    let plan = folder.update(&spec("2", &[LIST_ITEMS, GET_ITEM, DELETE_ITEM, GET_ORDER].concat()));

    assert_eq!(plan.environments, []);
    assert_eq!(folder.environments.environments.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["local"]);

    // A Secret new to the spec is still added, to the environment the spec's server has.
    let plan = folder.update(&format!("{}{SECURED}", v1()));
    let additions: Vec<_> =
        plan.environments.iter().map(|e| (e.name.as_str(), e.variables.len(), e.secrets.join(","))).collect();
    assert_eq!(additions, [("default", 0, "key".to_string())]);
}

#[test]
fn picking_nothing_the_spec_has_adds_nothing() {
    let mut folder = generated();
    folder.edit("items.http", "GET {{baseUrl}}/items\n#~ &limit=20", "GET {{baseUrl}}/items?limit=5");

    // Not "every operation", which is what naming none means to generation.
    let plan = folder.update_picking(&v1(), &["noSuchOperation"]);

    assert_eq!(plan.added, []);
    let removals: Vec<_> = plan.removals.iter().map(|r| (r.name.as_str(), r.edited)).collect();
    assert_eq!(removals, [("listItems", true), ("getItem", false), ("getOrder", false)]);
    assert_eq!(folder.names("items.http"), ["listItems"]);
    assert_eq!(plan.environments, []);
    assert_eq!(
        folder.record.as_ref().unwrap().base.environments.len(),
        1,
        "what the import generated is still on record"
    );
}

// ---------------------------------------------------------------- options changed on update

#[test]
fn turning_descriptions_off_removes_the_param_lines_the_user_left_alone() {
    let mut folder = searching();
    folder.edit("items.http", "# @param q: What to find. Required.", "# @param q: The search terms.");

    let plan = folder.update_with(&spec("1", SEARCH), |o| o.param_descriptions = false);

    // As if the spec had dropped the descriptions: the user's edit is asked about once,
    // kept unless they take the spec's.
    assert_eq!(Folder::conflicts(&plan), [("search/query:q/description", "The search terms.", "")]);
    let text = folder.text("items.http");
    assert!(text.contains("# @param q: The search terms.\n"), "an edited line is kept: {text}");
    assert!(!text.contains("@header"), "an unedited line goes: {text}");
    assert!(!folder.record.as_ref().unwrap().options.param_descriptions, "the record has the new options");
    // And nothing is left to merge.
    assert_eq!(folder.plan(&spec("1", SEARCH)).files, []);
}

const OAUTH: &str = "components:\n  securitySchemes:\n    shop:\n      type: oauth2\n      flows:\n        clientCredentials: {tokenUrl: 'https://auth.shop.dev/token', scopes: {}}\nsecurity: [{shop: []}]\n";

fn auth_configurations(set: &EnvironmentSet, env: &str) -> Vec<String> {
    let env = set.environments.iter().find(|e| e.name == env).unwrap_or_else(|| panic!("no environment {env}"));
    env.auth_configurations.iter().map(|c| c.name.clone()).collect()
}

#[test]
fn turning_auth_configurations_on_and_off_merges_the_auth_lines_and_adds_to_the_environments() {
    let oauth = format!("{}{OAUTH}", v1());
    let mut folder = Folder::generate(&oauth, &GenerateOptions::default());
    // The user points the environment at their own server and turns a parameter on.
    folder.environments.environments[0].variables[0].value = "http://localhost:8080".into();
    folder.edit("items.http", "GET {{baseUrl}}/items\n#~ &limit=20", "GET {{baseUrl}}/items?limit=5");
    let before = folder.text("orders.http").to_string();

    let plan = folder.update_with(&oauth, |o| o.auth_configurations = true);

    assert_eq!(plan.conflicts, []);
    assert_eq!(
        folder.block("items.http", "listItems").trim_end(),
        "### List items\n# @name listItems\nGET {{baseUrl}}/items?limit=5\nAuthorization: Bearer {{$auth.token(\"shop\")}}"
    );
    assert!(folder.text("orders.http").contains("Authorization: Bearer {{$auth.token(\"shop\")}}\n"));
    let additions: Vec<_> = plan
        .environments
        .iter()
        .map(|e| (e.name.as_str(), e.variables.join(","), e.auth_configurations.join(",")))
        .collect();
    assert_eq!(additions, [("default", "clientId".to_string(), "shop".to_string())]);
    assert_eq!(auth_configurations(&folder.environments, "default"), ["shop"]);
    assert_eq!(
        variables(&folder.environments, "default")[0],
        ("baseUrl".into(), "http://localhost:8080".into(), false)
    );
    assert!(folder.record.as_ref().unwrap().options.auth_configurations);

    // And off again: the requests read the token Secret again, the environments keep what they have.
    let plan = folder.update_with(&oauth, |o| o.auth_configurations = false);

    assert_eq!(plan.conflicts, []);
    assert_eq!(folder.text("orders.http"), before);
    assert_eq!(plan.environments, []);
    assert_eq!(auth_configurations(&folder.environments, "default"), ["shop"]);
}

#[test]
fn switching_to_a_fixed_url_writes_it_into_each_request_and_no_environment() {
    let mut folder = generated();
    folder.edit("items.http", "@itemId = 7", "@itemId = 1234");
    folder.edit("orders.http", "GET {{baseUrl}}/orders/{{orderId}}", "GET {{baseUrl}}/orders/{{orderId}}/summary");

    let plan = folder.update_with(&v1(), |o| {
        o.base_url_mode = BaseUrlMode::Fixed;
        o.fixed_base_url = "https://staging.shop.dev".into();
    });

    // An edited request line is the user's, as with any change of the spec's.
    assert_eq!(
        Folder::conflicts(&plan),
        [(
            "getOrder/request-line",
            "GET {{baseUrl}}/orders/{{orderId}}/summary",
            "GET https://staging.shop.dev/orders/{{orderId}}"
        )]
    );
    assert_eq!(
        folder.text("items.http"),
        "# Generated by HttpDesk from \"Shop\" 1\n@itemId = 1234\n\n### List items\n# @name listItems\nGET https://staging.shop.dev/items\n#~ &limit=20\n\n### Get an item\n# @name getItem\nGET https://staging.shop.dev/items/{{itemId}}\n"
    );
    assert!(folder.text("orders.http").contains("GET {{baseUrl}}/orders/{{orderId}}/summary\n"));
    assert_eq!(plan.environments, []);
    assert_eq!(variables(&folder.environments, "default"), [("baseUrl".into(), "https://api.shop.dev".into(), false)]);
    let options = &folder.record.as_ref().unwrap().options;
    assert_eq!(
        (options.base_url_mode, options.fixed_base_url.as_str()),
        (BaseUrlMode::Fixed, "https://staging.shop.dev")
    );
    assert_eq!(folder.plan(&v1()).files, [], "nothing is left to merge");
}

#[test]
fn switching_to_an_environment_variable_reads_the_base_url_from_the_servers_environments() {
    let fixed = GenerateOptions { base_url_mode: BaseUrlMode::Fixed, ..Default::default() };
    let mut folder = Folder::generate(&v1(), &fixed);
    assert_eq!(folder.environments.environments.len(), 0);
    assert!(folder.text("items.http").contains("GET https://api.shop.dev/items\n"));
    // The user pointed one request at their own server.
    folder.edit("orders.http", "GET https://api.shop.dev/orders", "GET http://localhost:8080/orders");

    let plan = folder.update_with(&v1(), |o| o.base_url_mode = BaseUrlMode::Variable);

    assert!(folder.text("items.http").contains("GET {{baseUrl}}/items\n"), "{}", folder.text("items.http"));
    assert!(!folder.text("items.http").contains("@baseUrl"));
    assert_eq!(
        Folder::conflicts(&plan),
        [(
            "getOrder/request-line",
            "GET http://localhost:8080/orders/{{orderId}}",
            "GET {{baseUrl}}/orders/{{orderId}}"
        )]
    );
    let additions: Vec<_> =
        plan.environments.iter().map(|e| (e.name.as_str(), e.created, e.variables.join(","))).collect();
    assert_eq!(additions, [("default", true, "baseUrl".to_string())]);
    assert_eq!(variables(&folder.environments, "default"), [("baseUrl".into(), "https://api.shop.dev".into(), false)]);
    assert_eq!(folder.record.as_ref().unwrap().options.base_url_mode, BaseUrlMode::Variable);
}

/// An import made by the earlier Fixed URL, which wrote the URL as a file variable,
/// `@baseUrl = <url>`, at the top of each file, and read it in each request.
fn generated_with_a_fixed_url_file_variable(spec: &str) -> Folder {
    let url = "https://api.shop.dev";
    let mut folder = Folder::generate(spec, &GenerateOptions::default());
    folder.environments = EnvironmentSet::default();
    for text in folder.files.values_mut() {
        let (first, rest) = text.split_once('\n').unwrap();
        *text = format!("{first}\n@baseUrl = {url}\n{rest}");
    }
    let record = folder.record.as_mut().unwrap();
    record.options.base_url_mode = BaseUrlMode::Fixed;
    record.options.fixed_base_url = url.into();
    for file in &mut record.base.files {
        file.variables.insert(0, Variable { name: "baseUrl".into(), value: url.into() });
    }
    record.base.environments.clear();
    folder
}

#[test]
fn an_untouched_fixed_url_file_variable_gives_way_to_the_url_in_each_request() {
    let mut folder = generated_with_a_fixed_url_file_variable(&v1());
    folder.edit("items.http", "#~ &limit=20", "#~ &limit=5");

    let plan = folder.update(&v1());

    assert_eq!(plan.conflicts, []);
    assert_eq!(
        folder.text("items.http"),
        "# Generated by HttpDesk from \"Shop\" 1\n@itemId = 7\n\n### List items\n# @name listItems\nGET https://api.shop.dev/items\n#~ &limit=5\n\n### Get an item\n# @name getItem\nGET https://api.shop.dev/items/{{itemId}}\n"
    );
    let fresh = Folder::generate(&v1(), &GenerateOptions { base_url_mode: BaseUrlMode::Fixed, ..Default::default() });
    assert_eq!(folder.text("orders.http"), fresh.text("orders.http"));
    assert_eq!(plan.environments, []);
    assert_eq!(folder.plan(&v1()).files, [], "nothing is left to merge");
}

#[test]
fn an_edited_fixed_url_file_variable_is_written_into_the_requests_that_read_it() {
    let mut folder = generated_with_a_fixed_url_file_variable(&v1());
    folder.edit("items.http", "@baseUrl = https://api.shop.dev", "@baseUrl = http://localhost:8080");
    // A request of the user's own reads the variable too.
    let orders = format!("{}\n### Health\nGET {{{{baseUrl}}}}/health\n", folder.text("orders.http"));
    folder.files.insert("orders.http".into(), orders);

    let plan = folder.update(&spec("2", &[LIST_ITEMS, GET_ITEM, DELETE_ITEM, GET_ORDER].concat()));

    assert_eq!(plan.conflicts, []);
    let items = folder.text("items.http");
    assert!(!items.contains("@baseUrl"), "nothing reads it any more: {items}");
    assert!(items.contains("GET http://localhost:8080/items\n"), "the user's URL is kept: {items}");
    assert!(items.contains("GET http://localhost:8080/items/{{itemId}}\n"), "{items}");
    assert!(
        items.contains("DELETE https://api.shop.dev/items/{{itemId}}\n"),
        "a new request has the import's URL: {items}"
    );
    let orders = folder.text("orders.http");
    assert!(orders.contains("@baseUrl = https://api.shop.dev\n"), "the user's request still reads it: {orders}");
    assert!(orders.contains("GET https://api.shop.dev/orders/{{orderId}}\n"), "{orders}");
    assert!(orders.contains("GET {{baseUrl}}/health\n"), "{orders}");
}

#[test]
fn switching_a_fixed_url_file_variable_to_an_environment_variable_removes_it() {
    let mut folder = generated_with_a_fixed_url_file_variable(&v1());
    // The user pointed one file at their own server.
    folder.edit("orders.http", "@baseUrl = https://api.shop.dev", "@baseUrl = http://localhost:8080");

    let plan = folder.update_with(&v1(), |o| o.base_url_mode = BaseUrlMode::Variable);

    let items = folder.text("items.http");
    assert!(!items.contains("@baseUrl"), "left, it would hide the environment's: {items}");
    assert!(items.contains("GET {{baseUrl}}/items\n"), "{items}");
    // The edited URL is the user's in each request that read it, as an edited request line.
    assert_eq!(
        Folder::conflicts(&plan),
        [(
            "getOrder/request-line",
            "GET http://localhost:8080/orders/{{orderId}}",
            "GET {{baseUrl}}/orders/{{orderId}}"
        )]
    );
    let orders = folder.text("orders.http");
    assert!(!orders.contains("@baseUrl ="), "{orders}");
    assert!(orders.contains("GET http://localhost:8080/orders/{{orderId}}\n"), "{orders}");
    let additions: Vec<_> = plan.environments.iter().map(|e| (e.name.as_str(), e.created)).collect();
    assert_eq!(additions, [("default", true)]);
}

#[test]
fn the_grouping_stays_the_imports_whatever_the_update_is_given() {
    let mut folder = generated();

    let plan = folder.update_with(&spec("1", &[LIST_ITEMS, GET_ITEM, DELETE_ITEM, GET_ORDER].concat()), |o| {
        o.grouping = Grouping::Single;
        o.single_file_name = Some("all.http".into());
    });

    // Changing it is a Replace: the update adds to the files the import has.
    assert_eq!(plan.files.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["items.http"]);
    assert_eq!(folder.names("items.http"), ["listItems", "getItem", "deleteItem"]);
    assert_eq!(folder.record.as_ref().unwrap().options.grouping, Grouping::Tag);
}

/// The servers of httpbin's spec, none described.
const HTTPBIN_SERVERS: &str = "servers: [{url: 'https://httpbin.org'}, {url: 'http://httpbin.org'}, {url: 'https://eu.httpbin.org'}, {url: 'http://eu.httpbin.org'}]";

fn environment_names(set: &EnvironmentSet) -> Vec<&str> {
    set.environments.iter().map(|e| e.name.as_str()).collect()
}

#[test]
fn an_import_whose_undescribed_servers_were_named_server1_and_on_keeps_those_names() {
    let httpbin = |v: String| v.replace("servers: [{url: 'https://api.shop.dev'}]", HTTPBIN_SERVERS);
    let mut folder = Folder::generate(&httpbin(v1()), &GenerateOptions::default());
    assert_eq!(
        environment_names(&folder.environments),
        ["httpbin.org", "httpbin.org-http", "eu.httpbin.org", "eu.httpbin.org-http"]
    );
    // As HttpDesk named them before servers without a description were named after their host.
    let old = |i: usize| format!("server{}", i + 1);
    for (i, e) in folder.environments.environments.iter_mut().enumerate() {
        e.name = old(i);
    }
    for (i, e) in folder.record.as_mut().unwrap().base.environments.iter_mut().enumerate() {
        e.name = old(i);
    }

    // Nothing new to the spec: nothing to add, and no environment under a new name.
    let plan = folder.update(&httpbin(v1()));
    assert_eq!(plan.environments, []);
    assert_eq!(environment_names(&folder.environments), ["server1", "server2", "server3", "server4"]);

    // What the spec adds goes to the environment of the server's URL, under its old name.
    let plan = folder.update(&httpbin(format!("{}{SECURED}", v1())));
    let additions: Vec<_> =
        plan.environments.iter().map(|e| (e.name.as_str(), e.created, e.secrets.join(","))).collect();
    assert_eq!(
        additions,
        [
            ("server1", false, "key".into()),
            ("server2", false, "key".into()),
            ("server3", false, "key".into()),
            ("server4", false, "key".into())
        ]
    );
    assert_eq!(environment_names(&folder.environments), ["server1", "server2", "server3", "server4"]);
    assert_eq!(variables(&folder.environments, "server2")[0], ("baseUrl".into(), "http://httpbin.org".into(), false));
    assert_eq!(
        folder.plan(&httpbin(format!("{}{SECURED}", v1()))).environments,
        [],
        "and the record keeps the old names"
    );

    // A Replace keeps them too, rather than adding httpbin.org and the others beside them.
    folder.replace(&httpbin(v1()), &GenerateOptions::default());
    assert_eq!(environment_names(&folder.environments), ["server1", "server2", "server3", "server4"]);
    let recorded: Vec<_> = folder.record.as_ref().unwrap().base.environments.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(recorded, ["server1", "server2", "server3", "server4"]);
}
