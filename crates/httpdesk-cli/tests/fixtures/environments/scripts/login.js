client.global.set('sessionId', response.body.id);
// A computed name isn't known without running the script.
client.global.set("trace" + response.body.id, "1");
