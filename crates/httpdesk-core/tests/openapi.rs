//! OpenAPI loading, validation and `.http` generation tests.
//!
//! The opt-in "Generate Auth configurations" choice (#276) is covered at the end:
//! observed as the files and environments generated, and, with those written to a
//! workspace as the app writes them, as what the core's reader makes of them and what
//! a send's identity provider and API receive.

mod oauth;

use httpdesk_core::openapi::*;
use httpdesk_core::*;

/// (name, value, enabled) — descriptions are asserted separately.
fn kv(items: &[KeyValue]) -> Vec<(&str, &str, bool)> {
    items.iter().map(|i| (i.name.as_str(), i.value.as_str(), i.enabled)).collect()
}

const PETSTORE: &str = include_str!("fixtures/openapi/petstore-3.0.yaml");
const LIBRARY: &str = include_str!("fixtures/openapi/library-3.1.json");

fn petstore() -> OpenApiDoc {
    OpenApiDoc::parse(PETSTORE, None).expect("petstore parses")
}

fn library() -> OpenApiDoc {
    OpenApiDoc::parse(LIBRARY, None).expect("library parses")
}

fn generate(doc: &OpenApiDoc, grouping: Grouping) -> GenerationOutput {
    doc.generate(&GenerateOptions { grouping, ..Default::default() })
}

fn file<'a>(out: &'a GenerationOutput, name: &str) -> &'a HttpFile {
    &out.files.iter().find(|f| f.relative_path == name).unwrap_or_else(|| panic!("no {name}")).file
}

fn request<'a>(f: &'a HttpFile, name: &str) -> &'a Request {
    f.requests.iter().find(|r| r.name == name).unwrap_or_else(|| panic!("no request {name}"))
}

// ---------------------------------------------------------------- summary

#[test]
fn summarizes_openapi_30_yaml() {
    let s = petstore().summary();
    assert_eq!(s.title, "Swagger Petstore");
    assert_eq!(s.version, "1.0.0");
    assert_eq!(s.openapi_version, "3.0.3");
    assert_eq!(s.tags, ["pet", "store"]);
    assert_eq!(s.servers[0].url, "https://petstore.example.com/v1", "server variables use defaults");
    assert_eq!(s.servers[0].description.as_deref(), Some("Production"));
    let ids: Vec<_> = s.operations.iter().map(|o| o.id.as_str()).collect();
    assert_eq!(ids, ["listPets", "createPet", "showPetById", "deletePet", "uploadPhoto", "placeOrder", "GET /health"]);
    let delete = &s.operations[3];
    assert_eq!((delete.method.as_str(), delete.path.as_str(), delete.deprecated), ("DELETE", "/pets/{petId}", true));
    assert!(s.warnings.is_empty(), "{:?}", s.warnings);
}

#[test]
fn summarizes_openapi_31_json_and_ignores_webhooks() {
    let s = library().summary();
    assert_eq!(s.openapi_version, "3.1.0");
    assert_eq!(s.operations.len(), 3, "webhooks are not operations");
    assert_eq!(s.operations[2].id, "GET /categories/{categoryId}");
    assert_eq!(s.tags, ["books", "categories"]);
}

// ---------------------------------------------------------------- validation

#[test]
fn rejects_invalid_documents_with_clear_errors() {
    let err = OpenApiDoc::parse("swagger: '2.0'\ninfo: {title: x, version: '1'}\npaths: {}\n", None).unwrap_err();
    assert!(err.to_string().contains("Swagger 2.0"), "{err}");

    let err = OpenApiDoc::parse("name: not a spec\n", None).unwrap_err();
    assert!(matches!(err, OpenApiError::NotOpenApi(_)), "{err}");

    let err = OpenApiDoc::parse("openapi: 3.0.0\ninfo: [unclosed\n", None).unwrap_err();
    assert!(matches!(err, OpenApiError::Parse(_)), "{err}");

    let err = OpenApiDoc::parse("openapi: 2.5.0\ninfo: {title: x, version: '1'}\npaths: {}\n", None).unwrap_err();
    assert!(matches!(err, OpenApiError::Unsupported(_)), "{err}");

    let err = OpenApiDoc::parse("openapi: 3.0.0\ninfo: {title: x, version: '1'}\n", None).unwrap_err();
    assert!(err.to_string().contains("paths"), "{err}");

    let err = OpenApiDoc::parse("openapi: 3.0.0\npaths: {}\n", None).unwrap_err();
    assert!(err.to_string().contains("info"), "{err}");

    // 3.1 allows documents without paths; that's a warning, not an error.
    let doc = OpenApiDoc::parse("openapi: 3.1.0\ninfo: {title: x, version: '1'}\n", None).unwrap();
    assert_eq!(doc.summary().warnings, ["The specification defines no paths"]);
}

#[test]
fn versions_newer_than_31_load_with_a_warning() {
    let newer = |v: &str| format!("OpenAPI {v} is newer than 3.1; generating on a best-effort basis");
    for v in ["3.2.0", "3.2", "3.3.1"] {
        let doc =
            OpenApiDoc::parse(&format!("openapi: {v}\ninfo: {{title: x, version: '1'}}\npaths: {{}}\n"), None).unwrap();
        assert_eq!(doc.summary().warnings, [newer(v), "The specification defines no paths".into()]);
        // Like 3.1, `paths` is optional.
        let doc = OpenApiDoc::parse(&format!("openapi: {v}\ninfo: {{title: x, version: '1'}}\n"), None).unwrap();
        assert_eq!(doc.summary().warnings, [newer(v), "The specification defines no paths".into()]);
    }
    let doc =
        OpenApiDoc::parse(r#"{"openapi": "3.2.0", "info": {"title": "x", "version": "1"}, "paths": {"/a": {}}}"#, None)
            .unwrap();
    assert_eq!(doc.summary().warnings, [newer("3.2.0")], "JSON specs warn the same way");
    for v in ["3.0.3", "3.1.0", "3.1.1"] {
        let doc =
            OpenApiDoc::parse(&format!("openapi: {v}\ninfo: {{title: x, version: '1'}}\npaths: {{/a: {{}}}}\n"), None)
                .unwrap();
        assert!(doc.summary().warnings.is_empty(), "{v}: {:?}", doc.summary().warnings);
    }
}

#[test]
fn errors_serialize_as_messages() {
    let err = OpenApiDoc::parse("{}", None).unwrap_err();
    assert_eq!(serde_json::to_value(&err).unwrap(), serde_json::Value::String(err.to_string()));
}

// ---------------------------------------------------------------- generation

#[test]
fn groups_by_tag_path_and_single_file() {
    let doc = petstore();
    let names = |g| generate(&doc, g).files.iter().map(|f| f.relative_path.clone()).collect::<Vec<_>>();
    assert_eq!(names(Grouping::Tag), ["pet.http", "store.http", "default.http"]);
    assert_eq!(names(Grouping::Path), ["pets.http", "store.http", "health.http"]);
    assert_eq!(names(Grouping::Single), ["swagger-petstore.http"]);

    let out = doc.generate(&GenerateOptions {
        grouping: Grouping::Single,
        single_file_name: Some("petstore.http".into()),
        ..Default::default()
    });
    assert_eq!(out.files[0].relative_path, "petstore.http");
    assert_eq!(out.files[0].file.requests.len(), 7);
}

#[test]
fn generates_only_selected_operations() {
    let out = petstore().generate(&GenerateOptions {
        operation_ids: vec!["createPet".into(), "GET /health".into()],
        ..Default::default()
    });
    let names: Vec<_> = out.files.iter().flat_map(|f| f.file.requests.iter().map(|r| r.name.clone())).collect();
    assert_eq!(names, ["Create a pet", "Health check"]);
}

#[test]
fn query_and_header_params_follow_required_flag() {
    let out = generate(&petstore(), Grouping::Tag);
    let list = request(file(&out, "pet.http"), "List all pets");
    assert_eq!(list.url, "{{baseUrl}}/pets");
    assert_eq!(kv(&list.query.items), [("limit", "20", false), ("status", "available", true)]);
    let docs: Vec<_> = list.query.items.iter().map(|i| i.description.as_str()).collect();
    assert_eq!(
        docs,
        ["How many items to return at one time (max 100).", "Required. One of: available, pending, sold."]
    );
    assert_eq!(
        list.headers.items.iter().find(|h| h.name == "X-Trace").unwrap().description,
        "Required. Default: trace-1."
    );
    let headers: Vec<_> = list.headers.items.iter().map(|h| (h.name.as_str(), h.value.as_str(), h.enabled)).collect();
    assert_eq!(
        headers,
        [
            ("Accept", "application/json", true),
            ("X-Request-ID", "3fa85f64-5717-4562-b3fc-2c963f66afa6", false),
            ("X-Trace", "trace-1", true),
        ]
    );
    assert_eq!(list.comments, ["Returns all pets the caller can see.", "", "Supports paging."]);
    assert_eq!(list.directive("name"), Some("listPets"));
}

#[test]
fn path_params_become_file_variables() {
    let out = generate(&petstore(), Grouping::Tag);
    let pet = file(&out, "pet.http");
    assert_eq!(pet.header.variables, vec![Variable { name: "petId".into(), value: "42".into() }]);
    assert_eq!(request(pet, "Info for a specific pet").url, "{{baseUrl}}/pets/{{petId}}");
    assert_eq!(request(pet, "Upload a photo").url, "{{baseUrl}}/pets/{{petId}}/photo");

    let lib = generate(&library(), Grouping::Tag);
    assert_eq!(
        file(&lib, "categories.http").header.variables[0],
        Variable { name: "categoryId".into(), value: "fiction".into() }
    );
}

#[test]
fn auth_is_derived_from_security_requirements() {
    let out = generate(&petstore(), Grouping::Tag);
    let pet = file(&out, "pet.http");
    let list = request(pet, "List all pets");
    assert_eq!((list.auth.kind, list.auth.token.as_str()), (AuthKind::Bearer, "{{token}}"), "global security");
    let create = request(pet, "Create a pet");
    assert_eq!(
        (create.auth.kind, create.auth.username.as_str(), create.auth.password.as_str()),
        (AuthKind::Basic, "{{username}}", "{{password}}")
    );
    let show = request(pet, "Info for a specific pet");
    assert_eq!(show.auth.kind, AuthKind::ApiKey);
    assert_eq!(
        (show.auth.key_name.as_str(), show.auth.key_value.as_str(), show.auth.key_location),
        ("X-API-Key", "{{api_key}}", ApiKeyLocation::Header)
    );
    let order = request(file(&out, "store.http"), "Place an order");
    assert_eq!(order.auth.kind, AuthKind::None, "`security: []` disables auth");

    let lib = generate(&library(), Grouping::Tag);
    let create = request(file(&lib, "books.http"), "Add a book");
    assert_eq!((create.auth.key_location, create.auth.key_name.as_str()), (ApiKeyLocation::Query, "api_key"));
    let cat = request(file(&lib, "categories.http"), "Get a category tree");
    assert_eq!((cat.auth.kind, cat.auth.token.as_str()), (AuthKind::Bearer, "{{accessToken}}"), "oauth2 → bearer");
}

#[test]
fn bodies_are_derived_from_schemas_and_examples() {
    let out = generate(&petstore(), Grouping::Tag);
    let pet = file(&out, "pet.http");

    let create = request(pet, "Create a pet");
    assert_eq!(create.body.mode, BodyMode::Json);
    assert_eq!(create.header("Content-Type").unwrap().value, "application/json", "JSON preferred over XML");
    assert_eq!(create.body.text, "{\n  \"name\": \"Rex\",\n  \"tag\": \"string\",\n  \"birthday\": \"2024-01-01\"\n}");

    let upload = request(pet, "Upload a photo");
    assert_eq!(upload.body.mode, BodyMode::Multipart);
    assert_eq!(upload.header("Content-Type").unwrap().value, "multipart/form-data; boundary=WebAppBoundary");
    assert!(
        upload.body.text.contains("name=\"file\"; filename=\"file.png\"\nContent-Type: image/png\n\n< ./file.png"),
        "{}",
        upload.body.text
    );
    assert!(upload.body.text.contains("name=\"caption\"\n\nRex at the beach"));
    assert!(upload
        .body
        .text
        .contains("name=\"metadata\"\nContent-Type: application/json\n\n{\"takenAt\":\"2024-01-01T12:00:00Z\"}"));
    assert!(upload.body.text.ends_with("--WebAppBoundary--"));

    let order = request(file(&out, "store.http"), "Place an order");
    assert_eq!(order.body.mode, BodyMode::FormUrlEncoded);
    assert_eq!(order.body.text, "petId=7&quantity=1&note=leave%20at%20the%20door");

    // Delete: deprecated, cookie param, no body.
    let delete = request(pet, "deletePet");
    assert_eq!(delete.comments[0], "DEPRECATED");
    assert_eq!(delete.header("Cookie").map(|h| (h.value.as_str(), h.enabled)), Some(("session=abc123", false)));
    assert_eq!(delete.body.mode, BodyMode::None);
}

#[test]
fn openapi_31_schemas_handle_type_arrays_const_and_recursion() {
    let out = generate(&library(), Grouping::Tag);
    let create = request(file(&out, "books.http"), "Add a book");
    let body: serde_json::Value = serde_json::from_str(&create.body.text).unwrap();
    assert_eq!(
        body,
        serde_json::json!({
            "title": "Dune", "subtitle": "string", "pages": 1, "kind": "book",
            "authors": ["Frank Herbert"], "isbn": "978-0441013593"
        })
    );
    let search = request(file(&out, "books.http"), "Search books");
    assert_eq!(
        kv(&search.query.items),
        [("q", "dune", true), ("filter[year]", "1965", false), ("filter[lang]", "en", false)]
    );
}

#[test]
fn recursive_schemas_terminate() {
    let spec = r##"{"openapi":"3.1.0","info":{"title":"t","version":"1"},"paths":{"/n":{"post":{
        "requestBody":{"content":{"application/json":{"schema":{"$ref":"#/components/schemas/Node"}}}},
        "responses":{"200":{"description":"ok"}}}}},
        "components":{"schemas":{"Node":{"type":"object","properties":{
            "name":{"type":"string"},"children":{"type":"array","items":{"$ref":"#/components/schemas/Node"}},
            "parent":{"$ref":"#/components/schemas/Node"}}}}}}"##;
    let out = OpenApiDoc::parse(spec, None).unwrap().generate(&GenerateOptions::default());
    let body = &out.files[0].file.requests[0].body.text;
    assert_eq!(body, "{\n  \"name\": \"string\",\n  \"children\": []\n}");
}

#[test]
fn xml_and_binary_bodies() {
    let spec = r##"
openapi: 3.0.0
info: {title: t, version: '1'}
paths:
  /xml:
    put:
      requestBody:
        content:
          application/xml:
            schema: {$ref: '#/components/schemas/Item'}
      responses: {'200': {description: ok}}
  /blob:
    put:
      requestBody:
        content:
          image/png:
            schema: {type: string, format: binary}
      responses: {'200': {description: ok}}
components:
  schemas:
    Item:
      type: object
      properties:
        name: {type: string, example: "A & B"}
        tags: {type: array, items: {type: string}}
"##;
    let out = OpenApiDoc::parse(spec, None).unwrap().generate(&GenerateOptions::default());
    let reqs = &out.files[0].file.requests;
    assert_eq!(reqs[0].body.mode, BodyMode::Xml);
    assert_eq!(
        reqs[0].body.text,
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<Item>\n  <name>A &amp; B</name>\n  <tags>string</tags>\n</Item>"
    );
    assert_eq!(reqs[1].body.mode, BodyMode::File);
    assert_eq!(reqs[1].body.text, "< ./body.png");
    assert_eq!(reqs[1].header("Content-Type").unwrap().value, "image/png");
}

#[test]
fn environments_hold_servers_and_secrets() {
    let out = generate(&petstore(), Grouping::Tag);
    let names: Vec<_> = out.environments.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(names, ["production", "local-development"]);
    assert_eq!(out.environments[0].variables, [("baseUrl".to_string(), "https://petstore.example.com/v1".to_string())]);
    assert_eq!(out.environments[1].variables[0].1, "http://localhost:8080/v1");
    let secrets: Vec<_> = out.environments[0].secrets.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    assert_eq!(secrets, [("token", ""), ("username", ""), ("password", ""), ("api_key", "")]);

    let custom =
        petstore().generate(&GenerateOptions { base_url_variable: "petstoreUrl".into(), ..Default::default() });
    assert_eq!(custom.environments[0].variables[0].0, "petstoreUrl");
    assert!(custom.files[0].file.requests[0].url.starts_with("{{petstoreUrl}}/"));

    let lib = generate(&library(), Grouping::Tag);
    assert_eq!(lib.environments.len(), 1);
    assert_eq!(lib.environments[0].name, "default");

    let bare = OpenApiDoc::parse("openapi: 3.0.0\ninfo: {title: t, version: '1'}\npaths: {}\n", None).unwrap();
    let env = &bare.generate(&GenerateOptions::default()).environments[0];
    assert_eq!((env.name.as_str(), env.variables[0].1.as_str()), ("default", "http://localhost"));
}

fn environment_names(servers: &str) -> Vec<String> {
    let text = format!("openapi: 3.0.0\ninfo: {{title: t, version: '1'}}\nservers:\n{servers}paths: {{}}\n");
    let doc = OpenApiDoc::parse(&text, None).unwrap();
    doc.generate(&GenerateOptions::default()).environments.into_iter().map(|e| e.name).collect()
}

#[test]
fn servers_without_a_description_are_named_after_their_host() {
    // As httpbin's spec has them: https and http, on two hosts, none described.
    let httpbin = "  - url: https://httpbin.org\n  - url: http://httpbin.org\n  - url: https://eu.httpbin.org\n  - url: http://eu.httpbin.org\n";
    assert_eq!(
        environment_names(httpbin),
        ["httpbin.org", "httpbin.org-http", "eu.httpbin.org", "eu.httpbin.org-http"]
    );

    // A port is part of the host; a path tells servers on one host apart.
    let paths = "  - url: https://api.example.com/v1\n  - url: https://api.example.com/v2\n  - url: http://localhost:8080/api\n";
    assert_eq!(environment_names(paths), ["api.example.com-v1", "api.example.com-v2", "localhost:8080"]);

    // A description still names its server, and a lone undescribed server is `default`.
    let mixed = "  - url: https://api.example.com\n    description: Production\n  - url: http://localhost:8080\n";
    assert_eq!(environment_names(mixed), ["production", "localhost:8080"]);
    assert_eq!(environment_names("  - url: https://api.example.com\n"), ["default"]);
    // The same URL twice is still two environments.
    assert_eq!(
        environment_names("  - url: https://api.example.com\n  - url: https://api.example.com\n"),
        ["api.example.com", "api.example.com-2"]
    );
}

#[test]
fn generated_files_serialize_and_reparse() {
    for doc in [petstore(), library()] {
        for grouping in [Grouping::Tag, Grouping::Path, Grouping::Single] {
            for f in generate(&doc, grouping).files {
                let text = serialize(&f.file);
                let back = parse(&text);
                assert_eq!(back.requests.len(), f.file.requests.len(), "{text}");
                assert_eq!(back.header.variables, f.file.header.variables);
                for (a, b) in back.requests.iter().zip(&f.file.requests) {
                    assert_eq!((&a.name, &a.method, &a.url), (&b.name, &b.method, &b.url));
                    assert_eq!(a.query.items.len(), b.query.items.len(), "{text}");
                    assert_eq!(Auth { raw: None, ..a.auth.clone() }, b.auth, "{text}");
                    assert_eq!(a.body.text, b.body.text, "{text}");
                    assert_eq!(a.body.mode, b.body.mode, "{text}");
                }
            }
        }
    }
}

#[test]
fn snapshot_petstore_pet_file() {
    let out = generate(&petstore(), Grouping::Tag);
    insta::assert_snapshot!("petstore_pet", serialize(file(&out, "pet.http")));
    insta::assert_snapshot!("petstore_store", serialize(file(&out, "store.http")));
}

#[test]
fn snapshot_library_books_file() {
    let out = generate(&library(), Grouping::Tag);
    insta::assert_snapshot!("library_books", serialize(file(&out, "books.http")));
}

#[test]
fn query_examples_are_decoded_in_the_table_and_escaped_once_in_the_file() {
    let spec = r#"
openapi: 3.0.3
info: {title: Search, version: '1'}
paths:
  /search:
    get:
      parameters:
        - {name: q, in: query, required: true, example: 'two words & more'}
      responses: {'200': {description: OK}}
"#;
    let out = generate(&OpenApiDoc::parse(spec, None).unwrap(), Grouping::Single);
    let file = &out.files[0].file;
    assert_eq!(kv(&file.requests[0].query.items), [("q", "two words & more", true)]);
    let text = serialize(file);
    assert!(text.contains("/search?q=two%20words%20%26%20more\n"), "{text}");
}

#[test]
fn description_lines_starting_with_at_stay_comments() {
    let spec = r#"
openapi: 3.0.3
info: {title: Notes, version: '1'}
paths:
  /notes:
    get:
      operationId: listNotes
      description: |
        Lists notes.
          @name other
        @timeout 1
      responses: {'200': {description: OK}}
"#;
    let out = generate(&OpenApiDoc::parse(spec, None).unwrap(), Grouping::Single);
    let text = serialize(&out.files[0].file);
    insta::assert_snapshot!("at_description_lines", text);
    let back = parse(&text);
    let names: Vec<_> = back.requests[0].directives.iter().map(|d| (d.name.as_str(), d.value.as_str())).collect();
    assert_eq!(names, [("name", "listNotes")], "{text}");
}

#[test]
fn example_bodies_never_contain_http_syntax_lines() {
    let spec = r#"
openapi: 3.0.3
info: {title: Notes, version: '1'}
paths:
  /notes:
    post:
      operationId: createNote
      requestBody:
        content:
          text/plain:
            example: |
              Intro
              ### Heading
              >> saved.txt
              > {% client.log(1) %}
              > handler.js
              ## not a separator
              end
      responses: {'200': {description: OK}}
  /notes/{id}:
    get:
      operationId: getNote
      parameters: [{name: id, in: path, required: true, schema: {type: string}}]
      responses: {'200': {description: OK}}
"#;
    let out = generate(&OpenApiDoc::parse(spec, None).unwrap(), Grouping::Single);
    let generated = &out.files[0].file;
    let text = serialize(generated);
    insta::assert_snapshot!("http_syntax_in_examples", text);
    let back = parse(&text);
    assert_eq!(back.requests.len(), generated.requests.len(), "{text}");
    let note = &back.requests[0];
    assert_eq!(note.response_handler, None, "{text}");
    assert_eq!(note.body.text, generated.requests[0].body.text.trim_end());
}

#[test]
fn invalid_json_specs_report_json_errors() {
    // Missing comma after the `openapi` member.
    let text = "{\n  \"openapi\": \"3.0.0\"\n  \"info\": {\"title\": \"x\", \"version\": \"1\"},\n  \"paths\": {}\n}\n";
    let err = OpenApiDoc::parse(text, None).unwrap_err();
    assert!(matches!(err, OpenApiError::Parse(_)), "{err}");
    let msg = err.to_string();
    assert!(msg.contains("invalid JSON") && msg.contains("line 3 column 3"), "{msg}");

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("api.json");
    std::fs::write(&path, format!("\n\n{text}")).unwrap();
    let msg = OpenApiDoc::load_file(&path).unwrap_err().to_string();
    assert!(msg.contains("invalid JSON") && msg.contains("line 5 column 3"), "{msg}");

    // A `.json` file that doesn't start with `{` is still judged as JSON.
    std::fs::write(&path, "<html>\n").unwrap();
    let msg = OpenApiDoc::load_file(&path).unwrap_err().to_string();
    assert!(msg.contains("invalid JSON") && msg.contains("line 1 column 1"), "{msg}");

    // YAML specs still report YAML errors.
    let msg = OpenApiDoc::parse("openapi: 3.0.0\ninfo: [unclosed\n", None).unwrap_err().to_string();
    assert!(msg.contains("invalid YAML"), "{msg}");
}

// ---------------------------------------------------------------- external refs

#[test]
fn resolves_relative_file_refs() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("schemas")).unwrap();
    std::fs::write(
        dir.path().join("schemas/pet.yaml"),
        "Pet:\n  type: object\n  properties:\n    name: {type: string, example: Fido}\n    owner: {$ref: '#/Owner'}\nOwner:\n  type: object\n  properties:\n    email: {type: string, format: email}\n",
    )
    .unwrap();
    std::fs::write(
        dir.path().join("api.yaml"),
        "openapi: 3.0.0\ninfo: {title: Ext, version: '1'}\npaths:\n  /pets:\n    post:\n      requestBody:\n        content:\n          application/json:\n            schema: {$ref: './schemas/pet.yaml#/Pet'}\n      responses: {'200': {description: ok}}\n  /missing:\n    post:\n      requestBody:\n        content:\n          application/json:\n            schema: {$ref: './nope.yaml#/X'}\n      responses: {'200': {description: ok}}\n",
    )
    .unwrap();
    let doc = OpenApiDoc::load_file(&dir.path().join("api.yaml")).unwrap();
    let out = doc.generate(&GenerateOptions::default());
    let body: serde_json::Value = serde_json::from_str(&out.files[0].file.requests[0].body.text).unwrap();
    assert_eq!(body, serde_json::json!({"name": "Fido", "owner": {"email": "user@example.com"}}));
    assert!(out.warnings.iter().any(|w| w.contains("nope.yaml")), "{:?}", out.warnings);

    // Without a base directory external refs are reported, not resolved.
    let text = std::fs::read_to_string(dir.path().join("api.yaml")).unwrap();
    let doc = OpenApiDoc::parse(&text, None).unwrap();
    assert!(doc.summary().warnings.iter().any(|w| w.contains("not resolved")));
}

#[test]
fn load_file_reports_missing_files() {
    let err = OpenApiDoc::load_file(std::path::Path::new("/definitely/not/here.yaml")).unwrap_err();
    assert!(matches!(err, OpenApiError::Io(_)), "{err}");
}

#[tokio::test]
async fn load_url_sends_a_user_agent() {
    use wiremock::matchers::{header_regex, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};
    // Mirrors api.weather.gov: 403 unless a User-Agent is present.
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/openapi.yaml"))
        .and(header_regex("user-agent", "^HttpDesk/"))
        .respond_with(ResponseTemplate::new(200).set_body_string(PETSTORE))
        .mount(&server)
        .await;
    Mock::given(method("GET")).respond_with(ResponseTemplate::new(403)).mount(&server).await;

    let doc = OpenApiDoc::load_url(&format!("{}/openapi.yaml", server.uri())).await.expect("spec loads");
    assert!(!doc.summary().operations.is_empty());
}

#[test]
fn parameter_descriptions_can_be_turned_off() {
    let opts = GenerateOptions { param_descriptions: false, ..Default::default() };
    let out = petstore().generate(&opts);
    for f in &out.files {
        let text = serialize(&f.file);
        assert!(!text.contains("# @param") && !text.contains("# @header"), "{text}");
        assert!(f.file.requests.iter().all(|r| r
            .query
            .items
            .iter()
            .chain(&r.headers.items)
            .all(|i| i.description.is_empty())));
    }
    // Request descriptions (operation summaries/descriptions) are unaffected.
    assert!(out.files.iter().any(|f| f.file.requests.iter().any(|r| !r.comments.is_empty())));
}

// ---------------------------------------------------------------- Auth configurations (#276)

const OAUTH: &str = include_str!("fixtures/openapi/oauth-3.0.yaml");

fn oauth_spec() -> OpenApiDoc {
    OpenApiDoc::parse(OAUTH, None).expect("the OAuth fixture parses")
}

/// The fixture generated with "Generate Auth configurations" on.
fn with_auth_configurations(doc: &OpenApiDoc) -> GenerationOutput {
    doc.generate(&GenerateOptions { auth_configurations: true, ..Default::default() })
}

/// The Bearer token of each generated request, by `# @name`.
fn bearer_tokens(out: &GenerationOutput) -> Vec<(String, String)> {
    let requests = out.files.iter().flat_map(|f| &f.file.requests);
    requests
        .filter(|r| r.auth.kind == AuthKind::Bearer)
        .map(|r| (r.directives[0].value.clone(), r.auth.token.clone()))
        .collect()
}

fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
}

/// The Auth configurations the fixture is to generate, by name: `generated-auth-configurations.json`,
/// which `src/lib/authConfiguration.test.ts` checks the Environments modal's form edits.
fn expected_configurations() -> Vec<env::AuthConfigurationEntry> {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/openapi/generated-auth-configurations.json")).unwrap();
    let configurations = fixture["configurations"].as_object().unwrap();
    configurations
        .iter()
        .map(|(name, value)| env::AuthConfigurationEntry {
            name: name.clone(),
            value: value.as_object().unwrap().clone(),
        })
        .collect()
}

/// Writes what was generated to the workspace root's environment files, as the app does.
fn write_environments(root: &std::path::Path, out: &GenerationOutput) {
    let mut set = env::load(root).unwrap();
    for environment in &out.environments {
        environment.merge_into(&mut set);
    }
    env::save_folder(root, root, &set, |_, _| {}).unwrap();
}

#[test]
fn without_the_choice_oauth2_schemes_stay_bearer_access_token_and_no_auth_configuration_is_generated() {
    let out = oauth_spec().generate(&GenerateOptions::default());
    assert_eq!(
        bearer_tokens(&out),
        pairs(&[
            ("listReports", "{{accessToken}}"),
            ("createReport", "{{accessToken}}"),
            ("whoAmI", "{{accessToken}}"),
            ("listOrders", "{{accessToken}}"),
            ("readArchive", "{{accessToken}}"),
            ("listSessions", "{{accessToken}}"),
        ])
    );
    for environment in &out.environments {
        assert!(environment.auth_configurations.is_empty());
        assert_eq!(environment.variables.len(), 1, "the base URL alone: {:?}", environment.variables);
        assert_eq!(environment.secrets, pairs(&[("accessToken", "")]));
    }
    assert!(out.warnings.is_empty(), "{:?}", out.warnings);
    let written = serde_json::to_value(&out.environments[0]).unwrap();
    assert_eq!(
        written.as_object().unwrap().keys().collect::<Vec<_>>(),
        ["name", "variables", "secrets"],
        "what the app receives is what it received before the choice existed"
    );
    let options = serde_json::from_str::<GenerateOptions>("{}").unwrap();
    assert!(!options.auth_configurations, "off unless asked for");
}

#[test]
fn with_the_choice_each_oauth2_scheme_becomes_an_auth_configuration_in_every_environment_and_its_requests_use_it() {
    let out = with_auth_configurations(&oauth_spec());

    assert_eq!(
        bearer_tokens(&out),
        pairs(&[
            ("listReports", "{{$auth.token(\"machine\")}}"),
            ("createReport", "{{$auth.token(\"machine\")}}"),
            ("whoAmI", "{{$auth.token(\"user_login\")}}"),
            ("listOrders", "{{$auth.token(\"user_login\")}}"),
            ("readArchive", "{{accessToken}}"),
            ("listSessions", "{{accessToken}}"),
        ])
    );
    let names: Vec<_> = out.environments.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(names, ["production", "staging"]);
    for environment in &out.environments {
        // Authorization code where the scheme has that flow, else client credentials;
        // the flow's URLs; the scopes its operations require, not all it declares.
        assert_eq!(environment.auth_configurations, expected_configurations(), "{}", environment.name);
        assert_eq!(environment.variables[1..], pairs(&[("clientId", "")]), "after the base URL");
        assert_eq!(environment.secrets, pairs(&[("clientSecret", ""), ("accessToken", "")]));
    }
    assert_eq!(
        out.warnings,
        [
            "Auth configuration \"user_login\" signs in through the redirect URL http://localhost:8765/callback: \
             register it with the identity provider, or change it in the Environments modal",
            "Security scheme `old_app` has only implicit and password flows, which HttpDesk cannot acquire a token \
             with: its requests keep `Bearer {{accessToken}}`",
            "Security scheme `sso` uses OpenID Connect discovery, which HttpDesk does not read: its requests keep \
             `Bearer {{accessToken}}`",
        ]
    );
}

#[test]
fn only_the_fallbacks_a_generated_request_uses_are_warned_about_and_given_a_secret() {
    let reports =
        GenerateOptions { operation_ids: vec!["listReports".into()], auth_configurations: true, ..Default::default() };
    let out = oauth_spec().generate(&reports);
    assert_eq!(out.environments[0].secrets, pairs(&[("clientSecret", "")]));
    assert_eq!(out.warnings.len(), 1, "the redirect URL to register: {:?}", out.warnings);
    assert_eq!(out.environments[0].auth_configurations, expected_configurations(), "every scheme of the spec");
}

#[test]
fn a_generated_reference_is_written_as_a_bearer_authorization_header_and_read_back_as_one() {
    let out = with_auth_configurations(&oauth_spec());
    let text = serialize(file(&out, "reports.http"));
    assert!(text.contains("Authorization: Bearer {{$auth.token(\"machine\")}}\n"), "{text}");
    let back = parse(&text);
    assert_eq!(
        (back.requests[0].auth.kind, back.requests[0].auth.token.as_str()),
        (AuthKind::Bearer, "{{$auth.token(\"machine\")}}")
    );
}

#[test]
fn a_scheme_with_no_usable_flow_or_a_name_a_reference_cannot_hold_keeps_bearer_access_token_with_a_warning() {
    let spec = r#"
openapi: 3.0.3
info: { title: t, version: '1' }
paths:
  /a:
    get: { operationId: a, security: [{ 'my "api"': [] }], responses: { '200': { description: ok } } }
  /b:
    get: { operationId: b, security: [{ no_url: [] }], responses: { '200': { description: ok } } }
  /c:
    get: { operationId: c, security: [{ relative: [] }], responses: { '200': { description: ok } } }
components:
  securitySchemes:
    'my "api"':
      type: oauth2
      flows: { clientCredentials: { tokenUrl: https://id.example.com/token, scopes: {} } }
    no_url:
      type: oauth2
      flows: { authorizationCode: { authorizationUrl: https://id.example.com/authorize, scopes: {} } }
    relative:
      type: oauth2
      flows: { clientCredentials: { tokenUrl: /oauth/token, scopes: {} } }
"#;
    let out = with_auth_configurations(&OpenApiDoc::parse(spec, None).unwrap());
    assert_eq!(
        bearer_tokens(&out),
        pairs(&[("a", "{{accessToken}}"), ("b", "{{accessToken}}"), ("c", "{{$auth.token(\"relative\")}}")])
    );
    let generated = &out.environments[0].auth_configurations;
    assert_eq!(generated.len(), 1);
    // A relative URL is resolved as a relative server URL is; no required scope, no `Scope`.
    assert_eq!(
        serde_json::Value::Object(generated[0].value.clone()),
        serde_json::json!({
            "Type": "OAuth2",
            "Grant Type": "Client Credentials",
            "Token URL": "http://localhost/oauth/token",
            "Client ID": "{{clientId}}",
            "Client Secret": "{{clientSecret}}"
        })
    );
    assert_eq!(
        out.warnings,
        [
            "Security scheme `my \"api\"` has a name an Auth configuration reference cannot hold (quotes, commas, \
             brackets or braces): its requests keep `Bearer {{accessToken}}`",
            "Security scheme `no_url` has no authorizationCode flow with both its URLs and no clientCredentials \
             flow with a token URL: its requests keep `Bearer {{accessToken}}`",
        ]
    );
}

#[test]
fn importing_again_keeps_an_auth_configuration_the_environment_already_has() {
    let ws = oauth::Workspace::new();
    let edited =
        serde_json::json!({ "Type": "OAuth2", "Grant Type": "Client Credentials", "Token URL": "https://mine" });
    ws.public_env("", serde_json::json!({ "production": oauth::with_auth("machine", edited.clone()) }));

    write_environments(ws.root(), &with_auth_configurations(&oauth_spec()));

    let set = env::load(ws.root()).unwrap();
    let production = set.environments.iter().find(|e| e.name == "production").unwrap();
    let names: Vec<_> = production.auth_configurations.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["machine", "user_login"]);
    assert_eq!(serde_json::Value::Object(production.auth_configurations[0].value.clone()), edited);
}

#[test]
fn the_cores_reader_accepts_each_generated_auth_configuration_once_the_client_is_filled_in() {
    use httpdesk_core::auth::config::{ChallengeMethod, Placement};
    use httpdesk_core::auth::{self, Grant};

    let ws = oauth::Workspace::new();
    write_environments(ws.root(), &with_auth_configurations(&oauth_spec()));
    // The client secret is a Secret: it went to the private file, the configuration to the shared one.
    let private = std::fs::read_to_string(ws.root().join(env::PRIVATE_ENV_FILE)).unwrap();
    assert!(private.contains("clientSecret") && !private.contains("Security"), "{private}");
    let shared = std::fs::read_to_string(ws.root().join(env::ENV_FILE)).unwrap();
    assert!(shared.contains("\"Security\"") && !shared.contains("\"clientSecret\""), "{shared}");

    for environment in ["production", "staging"] {
        let configurations = auth::configurations(ws.root(), ws.root(), environment);
        assert_eq!(configurations.names(), ["machine", "user_login"]);
        let mut variables = env::variables(&env::load(ws.root()).unwrap(), Some(environment));
        // As generated, the client is still to fill in: that is what the reader reports.
        let unfilled = configurations.resolve("machine", &variables).unwrap_err();
        assert!(matches!(unfilled.problem, auth::AuthProblem::MissingKey { .. }), "{unfilled}");
        variables.insert("clientId".into(), "my-client".into());

        // Without a client secret, the authorization-code client is a public one.
        let Grant::AuthorizationCode(code) = configurations.resolve("user_login", &variables).unwrap().grant else {
            panic!("user_login is an authorization-code configuration")
        };
        assert_eq!(code.token.client_secret, None);
        variables.insert("clientSecret".into(), "s3cr3t".into());

        let machine = configurations.resolve("machine", &variables).unwrap();
        assert!(machine.unsupported_keys.is_empty(), "{:?}", machine.unsupported_keys);
        assert_eq!(machine.secret_values, ["s3cr3t"], "masked as a Secret");
        let Grant::ClientCredentials(client) = machine.grant else {
            panic!("machine is a client-credentials configuration")
        };
        assert_eq!(client.token_url, "https://id.example.com/oauth/token");
        assert_eq!((client.client_id.as_str(), client.client_secret.as_deref()), ("my-client", Some("s3cr3t")));
        assert_eq!(client.credentials, Placement::Basic);
        assert_eq!(client.scope.as_deref(), Some("reports:read reports:write orders:read"));
        assert!(client.parameters.is_empty());

        let user = configurations.resolve("user_login", &variables).unwrap();
        assert!(user.unsupported_keys.is_empty(), "{:?}", user.unsupported_keys);
        let Grant::AuthorizationCode(code) = user.grant else { panic!("an authorization-code configuration") };
        assert_eq!(code.auth_url, "https://id.example.com/oauth/authorize");
        assert_eq!(code.token.token_url, "https://id.example.com/oauth/token");
        assert_eq!(
            (code.redirect.url.as_str(), code.redirect.host.as_str(), code.redirect.port, code.redirect.path.as_str()),
            ("http://localhost:8765/callback", "localhost", 8765, "/callback")
        );
        assert_eq!((code.token.client_id.as_str(), code.token.client_secret.as_deref()), ("my-client", Some("s3cr3t")));
        assert_eq!(code.token.scope.as_deref(), Some("profile orders:read"));
        let pkce = code.pkce.expect("PKCE is on");
        assert!(pkce.method == ChallengeMethod::S256 && pkce.verifier.is_none());
    }
}

#[tokio::test]
async fn a_generated_request_sent_from_the_generated_files_acquires_its_token_from_the_specs_token_url() {
    use oauth::*;

    let server = server(&[token("tok-1")]).await;
    let spec = format!(
        r#"
openapi: 3.0.3
info: {{ title: Reports, version: '1' }}
servers: [{{ url: '{api}/v1' }}]
paths:
  /reports:
    get:
      operationId: listReports
      security: [{{ machine: ['reports:read', 'audit'] }}]
      responses: {{ '200': {{ description: ok }} }}
components:
  securitySchemes:
    machine:
      type: oauth2
      flows: {{ clientCredentials: {{ tokenUrl: '{api}{TOKEN_PATH}', scopes: {{}} }} }}
"#,
        api = server.uri()
    );
    let out = with_auth_configurations(&OpenApiDoc::parse(&spec, None).unwrap());
    let ws = Workspace::new();
    write_environments(ws.root(), &out);
    // The user fills in the client: its ID in the shared file, its secret in the private one.
    let mut set = env::load(ws.root()).unwrap();
    for variable in &mut set.environments[0].variables {
        match variable.name.as_str() {
            "clientId" => variable.value = "my-client".into(),
            "clientSecret" => variable.value = "s3cr3t".into(),
            _ => {}
        }
    }
    env::save_folder(ws.root(), ws.root(), &set, |_, _| {}).unwrap();
    let text = serialize(&out.files[0].file);
    let session = std::sync::Arc::new(httpdesk_core::session::Session::default());
    let ctx = context(ws.root(), Some("default"), &session);

    let sent = send_one(&ctx, &ws.file("reports/default.http"), &text, 0).await.unwrap();

    assert_eq!(sent.response.status, 200);
    assert!(sent.response.warnings.is_empty(), "{:?}", sent.response.warnings);
    let api = received(&server, "/v1/reports").await.pop().expect("the API was called");
    assert_eq!(header(&api, "authorization").as_deref(), Some("Bearer tok-1"));
    let requests = token_requests(&server).await;
    assert_eq!(requests.len(), 1);
    assert_eq!(basic(&requests[0]), Some(("my-client".to_string(), "s3cr3t".to_string())));
    assert_eq!(form(&requests[0]), pairs(&[("grant_type", "client_credentials"), ("scope", "reports:read audit")]));
}

// ---------------------------------------------------------------- Fixed base URL (#396)

/// The spec generated with the base URL fixed to `url`.
fn with_fixed_url(doc: &OpenApiDoc, url: &str) -> GenerationOutput {
    doc.generate(&GenerateOptions {
        base_url_mode: BaseUrlMode::Fixed,
        fixed_base_url: url.into(),
        ..Default::default()
    })
}

/// A spec with no security schemes at all.
fn open_spec() -> OpenApiDoc {
    let spec = "openapi: 3.0.0\ninfo: {title: Open, version: '1'}\nservers:\n  - url: https://open.example.com\n\
                paths:\n  /things:\n    get:\n      operationId: listThings\n      responses: {'200': {description: OK}}\n";
    OpenApiDoc::parse(spec, None).unwrap()
}

#[test]
fn the_base_url_is_an_environment_variable_unless_asked_otherwise() {
    let options = serde_json::from_str::<GenerateOptions>("{}").unwrap();
    assert_eq!(options.base_url_mode, BaseUrlMode::Variable);
    let fixed = serde_json::from_str::<GenerateOptions>(r#"{"baseUrlMode":"fixed","fixedBaseUrl":"http://x"}"#);
    let fixed = fixed.unwrap();
    assert_eq!((fixed.base_url_mode, fixed.fixed_base_url.as_str()), (BaseUrlMode::Fixed, "http://x"));

    // A fixed URL given without the mode changes nothing.
    let ignored =
        petstore().generate(&GenerateOptions { fixed_base_url: "http://ignored".into(), ..Default::default() });
    let names: Vec<_> = ignored.environments.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(names, ["production", "local-development"]);
    assert!(ignored.files.iter().all(|f| f.file.header.variables.iter().all(|v| v.name != "baseUrl")));
}

#[test]
fn a_fixed_url_is_written_straight_into_each_request() {
    let out = with_fixed_url(&petstore(), "http://localhost:8080/v1");
    assert_eq!(out.files.len(), 3);
    for f in &out.files {
        let names: Vec<_> = f.file.header.variables.iter().map(|v| v.name.as_str()).collect();
        assert!(!names.contains(&"baseUrl"), "no base URL variable in {}: {names:?}", f.relative_path);
        assert!(f.file.requests.iter().all(|r| r.url.starts_with("http://localhost:8080/v1/")), "{}", f.relative_path);
    }
    insta::assert_snapshot!("petstore_pet_fixed_url", serialize(file(&out, "pet.http")));

    // The variable's name plays no part, and a trailing slash doesn't double up.
    let custom = petstore().generate(&GenerateOptions {
        base_url_mode: BaseUrlMode::Fixed,
        fixed_base_url: "https://petstore.example.com/v1/".into(),
        base_url_variable: "petstoreUrl".into(),
        ..Default::default()
    });
    let pet = file(&custom, "pet.http");
    assert!(pet.header.variables.iter().all(|v| v.name != "petstoreUrl"), "{:?}", pet.header.variables);
    assert_eq!(pet.requests[0].url, "https://petstore.example.com/v1/pets");
}

#[test]
fn with_a_fixed_url_secrets_live_in_a_single_default_environment_without_a_base_url() {
    let out = with_fixed_url(&petstore(), "https://petstore.example.com/v1");
    assert_eq!(out.environments.len(), 1, "no environment per server");
    let env = &out.environments[0];
    assert_eq!(env.name, "default");
    assert!(env.variables.is_empty(), "{:?}", env.variables);
    let secrets: Vec<_> = env.secrets.iter().map(|(k, _)| k.as_str()).collect();
    assert_eq!(secrets, ["token", "username", "password", "api_key"]);

    let oauth = oauth_spec().generate(&GenerateOptions {
        base_url_mode: BaseUrlMode::Fixed,
        fixed_base_url: "https://reports.example.com".into(),
        auth_configurations: true,
        ..Default::default()
    });
    assert_eq!(oauth.environments.len(), 1);
    let env = &oauth.environments[0];
    assert_eq!(env.name, "default");
    assert_eq!(env.variables, pairs(&[("clientId", "")]), "only the client id, no base URL");
    assert_eq!(env.secrets, pairs(&[("clientSecret", ""), ("accessToken", "")]));
    assert_eq!(env.auth_configurations, expected_configurations());
}

#[test]
fn with_a_fixed_url_a_spec_with_no_secrets_or_auth_configurations_writes_no_environment() {
    let out = with_fixed_url(&open_spec(), "https://open.example.com");
    assert!(out.environments.is_empty(), "{:?}", out.environments);
    assert_eq!(out.files[0].file.header.variables, []);
    assert_eq!(out.files[0].file.requests[0].url, "https://open.example.com/things");

    // The same spec with the default mode still has its environment.
    let variable = open_spec().generate(&GenerateOptions::default());
    assert_eq!(variable.environments.len(), 1);
    assert_eq!(variable.environments[0].variables, pairs(&[("baseUrl", "https://open.example.com")]));
}
