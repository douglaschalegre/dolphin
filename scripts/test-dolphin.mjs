import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { detectLocalHindsight, HINDSIGHT_INSTALL_GUIDE, openHindsightGuide } from "../lib/hindsight.ts";

const install = join(homedir(), ".pi/agent/install");
const modules = process.env.PI_NODE_MODULES || join(install, "releases",
  (await readFile(join(install, "current-version"), "utf8")).trim(), "node_modules");
const memoryBanks = new Map(), callsToMemory = [];
let fail = "";
let localState = "offline";
const validLocalSpec = {
  info: { title: "Hindsight HTTP API" },
  paths: { "/v1/default/banks/{bank_id}/memories/recall": { post: {} }, "/v1/default/banks/{bank_id}/consolidate": { post: {} } },
};
const request = (url, options) => {
  const u = new URL(url);
  if (u.origin === "http://127.0.0.1:8888") {
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.method, undefined, "detection is read-only");
    if (localState === "offline") throw new Error("connection refused");
    if (u.pathname === "/openapi.json") return Response.json(localState === "unrelated" ? { info: { title: "Other HTTP API" }, paths: {} } : validLocalSpec);
    if (u.pathname === "/health") return Response.json({ status: localState === "ready" ? "healthy" : "unhealthy" },
      { status: localState === "ready" ? 200 : 503 });
    throw Error(u.pathname);
  }
  assert.equal(u.origin, "http://127.0.0.1:9911", "network disabled outside Hindsight fake");
  const [, bank, route] = u.pathname.match(/^\/v1\/default\/banks\/([^/]+)(.*)$/);
  const body = options.body && JSON.parse(options.body);
  const method = options.method;
  callsToMemory.push({ bank, route, body, method, auth: options.headers.Authorization });
  if (fail && route === fail) return Response.json({}, { status: 503 });
  if (!memoryBanks.has(bank)) memoryBanks.set(bank, { evidence: new Map(), observations: [] });
  const m = memoryBanks.get(bank);
  if (route === "" && method === "PUT") return Response.json({ bank_id: bank, name: body.name });
  if (route === "/config" && method === "PATCH") {
    assert.deepEqual(body, { updates: { enable_auto_consolidation: false } });
    return Response.json({ bank_id: bank, config: { enable_auto_consolidation: false } });
  }
  if (route === "/memories/recall") return Response.json({ results: m.observations });
  if (route === "/memories") {
    for (const item of body.items) m.evidence.set(item.document_id, item.content);
    return Response.json({ success: true });
  }
  if (route === "/consolidate") {
    m.observations = [...m.evidence].slice(-1).map(([id, text]) => ({ id: "obs-" + id, text, source_fact_ids: [id] }));
    return Response.json({ operation_id: "op-1" });
  }
  if (route === "/operations/op-1") return Response.json({ status: "completed" });
  throw Error(route);
};
globalThis.fetch = async (url, options) => request(url, options);
const load = (name) => import(pathToFileURL(join(resolve(modules), "@earendil-works", name, "dist/index.js")).href);
const { AgentSessionRuntime, createAgentSession, CustomMessageComponent, DefaultResourceLoader, FooterComponent, initTheme, ModelRuntime, SessionManager, SettingsManager } = await load("pi-coding-agent");
initTheme("dark", false);
const { fauxProvider, fauxAssistantMessage: answer, fauxToolCall: call } = await load("pi-ai");
const { Container, getKeybindings, visibleWidth, stripTerminalSequences, sliceByColumn, TuiAltScreen, Text, VStack, ScrollView } = await load("pi-tui");
const { renderLayoutFrame } = await import(pathToFileURL(join(resolve(modules), "@earendil-works/pi-tui/dist/layout.js")).href);

function drawerFixture() {
  const terminal = { columns: 120, rows: 30, write() {}, hideCursor() {}, showCursor() {} };
  const tui = new TuiAltScreen(terminal);
  let renders = 0;
  tui.requestRender = () => { renders++; };
  tui.showOverlay = () => { throw new Error("drawer must not use overlays"); };
  const editor = { render: width => ["EDITOR".padEnd(width - 3) + "END"], invalidate() {} };
  const root = new VStack([
    { component: new ScrollView(new Text("The full chat must remain readable. ".repeat(25), 0, 0)), basis: 0, grow: 1 },
    { component: editor, basis: 1 },
  ]);
  tui.setLayoutRoot(root);
  tui.setFocus(editor);
  const frame = () => renderLayoutFrame(Reflect.get(tui, "layoutRoot"), terminal.columns, terminal.rows, () => {});
  return { tui, root, editor, frame, renders: () => renders };
}
const extension = process.env.PI_BDI_EXTENSION ? resolve(process.env.PI_BDI_EXTENSION) : fileURLToPath(new URL("../extensions/dolphin.ts", import.meta.url));
const tools = (...calls) => answer(calls, { stopReason: "toolUse" });
async function open(t, responses, factories = [], project, drawerTui, bankName, profileUI = false) {
  const temp = project ?? await mkdtemp(join(tmpdir(), "pi-bdi-test-"));
  let session;
  t.after(async () => { session?.dispose(); await rm(temp, { recursive: true, force: true }); });
  const faux = fauxProvider({ tokensPerSecond: Infinity });
  faux.setResponses(responses);
  const runtime = await ModelRuntime.create({ authPath: join(temp, "auth.json"), modelsPath: null,
    modelsStorePath: join(temp, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
  runtime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false, keepRecentTokens: 1 }, retry: { enabled: false } });
  const bank = bankName ?? temp.split("/").at(-1).toLowerCase();
  const catalog = join(temp, "bdi-agents.json");
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = temp;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
  const initial = SessionManager.create(temp, join(temp, "sessions"));
  if (!profileUI) {
    const profile = { uid: randomUUID(), id: bank, url: "http://127.0.0.1:9911", bank };
    await writeFile(catalog, JSON.stringify({ version: 1, profiles: [profile] }));
    initial.appendCustomEntry("bdi-agent-profile-v1", { uid: profile.uid });
  }
  let loader;
  const make = async ({ sessionManager, sessionStartEvent }) => {
    loader = new DefaultResourceLoader({ cwd: temp, agentDir: temp, settingsManager,
      additionalExtensionPaths: [extension], extensionFactories: factories,
      noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    assert(loader.getExtensions().extensions.some(e => e.path === extension));
    return { ...await createAgentSession({ cwd: temp, agentDir: temp, resourceLoader: loader,
      modelRuntime: runtime, model: faux.getModel(), thinkingLevel: "off", settingsManager, sessionStartEvent,
      sessionManager, tools: ["read", "write", "probe_wait", "dolphin_intend", "dolphin_evaluate", "dolphin_learn"] }), services: { agentDir: temp, cwd: temp, modelRuntime: runtime }, diagnostics: [] };
  };
  ({ session } = await make({ sessionManager: initial }));
  const host = new AgentSessionRuntime(session, { agentDir: temp, cwd: temp, modelRuntime: runtime }, make);
  const errors = [];
  const widgets = [];
  const intentionWidgets = [];
  const workingMessages = [];
  const notices = [];
  const footer = new Map();
  const drawerColors = [];
  let drawerWidget, footerWidget;
  const nativeFooter = new FooterComponent();
  const parent = new Container();
  parent.addChild(nativeFooter);
  nativeFooter.render = () => {
    const title = session.sessionManager.getSessionName();
    return ["~/project (main)" + (title ? " • " + title : ""), "1.4% • test-model", "Other extension"];
  };
  const inputs = [], selections = [], confirms = [], confirmPrompts = [], customInputs = [], customFrames = [];
  t.after(() => { drawerWidget?.dispose?.(); footerWidget?.dispose?.(); });
  const uiContext = { theme: { fg: (color, text) => `<${color}>${text}</${color}>` },
      setWorkingMessage: message => workingMessages.push(message),
      setStatus: (key, value) => value === undefined ? footer.delete(key) : footer.set(key, value),
      setWidget: (key, lines, options) => {
        if (key === "dolphin-footer") {
          footerWidget?.dispose?.();
          footerWidget = typeof lines === "function" ? lines({ children: [parent] }, uiContext.theme) : undefined;
          assert.deepEqual(footerWidget?.render(), footerWidget ? [] : undefined);
        }
        if (key === "bdi-drawer") {
          drawerWidget?.dispose?.();
          drawerWidget = typeof lines === "function" ? lines(drawerTui, { fg: (color, text) => { drawerColors.push({ color, text }); return text; }, bg: (_color, text) => text, bold: text => text }) : undefined;
        }
        if (key === "bdi") widgets.push(lines);
        if (key === "bdi-intention") intentionWidgets.push({ lines, options });
      }, notify: (message) => notices.push(message),
      input: async () => inputs.shift(), select: async (_title, items) => {
        const answer = selections.shift();
        assert(answer === undefined || items.includes(answer), JSON.stringify(items));
        return answer;
      }, confirm: async (title, message) => { confirmPrompts.push({ title, message }); return confirms.shift() ?? false; },
      custom: async factory => {
        let result;
        const theme = { fg: (_color, text) => text, bold: text => text };
        const widget = await factory({ requestRender() {} }, theme, getKeybindings(), value => { result = value; });
        customFrames.push(widget.render(110).join("\n"));
        const keys = customInputs.shift();
        assert(keys, "expected explicit keys for the beta dialog");
        for (const key of keys) {
          widget.handleInput(key);
          if (result !== undefined) break;
          customFrames.push(widget.render(110).join("\n"));
        }
        assert(result !== undefined, "keys must close the beta dialog");
        return result;
      } };
  async function bind(next) {
    session = next;
    await session.bindExtensions({ onError: error => errors.push(error),
      mode: drawerTui || profileUI ? "tui" : "print", uiContext,
      commandContextActions: { waitForIdle: () => session.waitForIdle(), newSession: opts => host.newSession(opts) } });
  }
  host.setRebindSession(bind);
  await bind(session);
  const registered = loader.getExtensions().extensions.find(e => e.path === extension).commands;
  for (const command of ["belief", "desire", "intention", "agents", "dolphin"]) assert(registered.has(command), command);
  assert(!registered.has("bdi"));
  assert(!registered.has("bdi-agents"));
  const originalTools = session.getActiveToolNames();
  async function state() {
    await session.prompt("/dolphin status");
    const message = session.messages.findLast(m => m.role === "custom" && m.customType === "bdi");
    return message.details;
  }
  async function run(command) {
    await session.prompt(command);
    await session.waitForIdle();
    assert.deepEqual(errors, []);
  }
  const statusRenderer = loader.getExtensions().extensions.find(e => e.path === extension).messageRenderers.get("bdi");
  const shortcut = loader.getExtensions().extensions.find(e => e.path === extension).shortcuts.get("ctrl+alt+b");
  const toggleShortcut = () => shortcut.handler({ mode: drawerTui ? "tui" : "print", ui: uiContext });
  return { get session() { return session; }, host, inputs, selections, confirms, confirmPrompts, customInputs, customFrames, catalog, footer, nativeFooter, temp, faux, state, run, originalTools, errors, widgets, intentionWidgets, workingMessages, notices, drawerColors, statusRenderer, toggleShortcut, bank };
}

test("drawer reserves its own column and restores chat width on close and reload", { timeout: 10000 }, async t => {
  const fixture = drawerFixture();
  const { tui, root, frame } = fixture;
  const app = await open(t, [], [], undefined, tui);
  assert.equal(Reflect.get(tui, "layoutRoot"), root);
  await app.toggleShortcut();
  const initial = frame();
  const [chat, drawer] = initial.root.children;
  assert.equal(chat.rect.width, 90);
  assert.equal(drawer.rect.x, 90);
  assert.equal(drawer.rect.width, 30);
  assert.equal(drawer.rect.height, 30);
  assert.equal(chat.rect.x + chat.rect.width, drawer.rect.x, "rectangles must not overlap");
  assert.equal(tui.getFocusedComponent(), fixture.editor);
  assert(initial.lines.every(line => visibleWidth(line) === 120));
  assert(stripTerminalSequences(sliceByColumn(initial.lines.at(-1), 0, 90)).includes("END"), "editor's right edge remains visible");
  assert(!/[┌┐│└┘]/u.test(initial.lines.join("\n")));
  await app.run("/dolphin stop");
  await app.run("/belief PostgreSQL 日本語");
  await app.run("/desire Keep the API stable");
  await app.run("/intention Check authentication");
  const content = frame().lines.map(line => stripTerminalSequences(sliceByColumn(line, 90, 120))).join(" ").replace(/\s+/g, " ");
  for (const value of ["PostgreSQL 日本語", "Objetivos", "Keep the API stable", "Compromissos", "Check authentication"]) assert(content.includes(value), value);
  assert(content.includes("● d1 Keep the API stable"));
  assert(content.includes("● i2 Check authentication"));
  assert(!content.includes("[pending]"));
  assert(app.drawerColors.some(({ color, text }) => color === "muted" && text === "●"));
  const legend = frame().lines.slice(-2).map(line => stripTerminalSequences(sliceByColumn(line, 90, 120))).join(" ");
  for (const status of ["pending", "ongoing", "achieved", "failed"]) assert(legend.includes(status));
  assert(fixture.renders() >= 4);
  assert.equal(app.faux.state.callCount, 0);
  tui.terminal.rows = 8;
  const short = frame();
  assert.equal(short.lines.length, 8);
  assert(short.lines.join("\n").includes("/dolphin status"));
  assert(short.lines.at(-1).includes("achieved"));
  assert(short.lines.at(-1).includes("failed"));
  tui.terminal.rows = 1;
  assert.equal(frame().lines.length, 1);
  tui.terminal.rows = 8;
  tui.terminal.columns = 80;
  const narrow = frame();
  assert.equal(narrow.root.children.length, 1);
  assert.equal(narrow.root.children[0].rect.width, 80);
  tui.terminal.columns = 150;
  assert.equal(frame().root.children[0].rect.width, 120);
  await app.toggleShortcut();
  assert.equal(Reflect.get(tui, "layoutRoot"), root);
  assert.equal(frame().root.rect.width, 150);
  await app.run("/dolphin drawer");
  assert.notEqual(Reflect.get(tui, "layoutRoot"), root);
  await app.session.reload();
  assert.equal(Reflect.get(tui, "layoutRoot"), root);
});

test("drawer reads live execution and evaluation changes from the same state", { timeout: 10000 }, async t => {
  const fixture = drawerFixture();
  fixture.tui.terminal.rows = 40;
  const panelText = () => fixture.frame().lines.map(line => stripTerminalSequences(sliceByColumn(line, 90, 120))).join(" ").replace(/\s+/g, " ");
  const app = await open(t, [intend("d1", "Inspect authentication"), () => {
    assert(panelText().includes("● i2 Inspect authentication"));
    assert(!panelText().includes("Verify authentication"), "adopted desire must leave the drawer's Desires list");
    assert(app.drawerColors.some(({ color, text }) => color === "accent" && text === "●"));
    return evaluate("d1");
  }], [], undefined, fixture.tui);
  await app.run("/dolphin drawer");
  await app.run("/desire Verify authentication");
  const text = panelText();
  assert(!text.includes("Verify authentication"));
  assert(text.includes("● i2 Inspect authentication"));
  const state = await app.state();
  assert.equal(state.desires[0].status, "achieved", "keep the objective available for evaluation");
  const report = app.session.messages.findLast(m => m.role === "custom" && m.customType === "bdi").content;
  assert(report.includes("## Objetivos\n—"));
  assert(!report.includes("Verify authentication"));
  assert(report.includes("Inspect authentication"));
});

test("drawer colors completed and failed items without status labels", { timeout: 10000 }, async t => {
  const fixture = drawerFixture();
  const app = await open(t, [evaluate("i1"), evaluate("i2", false), evaluate("i2", false)], [], undefined, fixture.tui);
  await app.run("/dolphin stop");
  await app.run("/intention Successful work");
  await app.run("/intention Failed work");
  await app.run("/dolphin drawer");
  await app.run("/dolphin run");
  app.drawerColors.length = 0;
  const lines = fixture.frame().lines.map(line => stripTerminalSequences(sliceByColumn(line, 90, 120)));
  const content = lines.join(" ").replace(/\s+/g, " ");
  assert(content.includes("● i1 Successful work"));
  assert(content.includes("● i2 Failed work"));
  assert(!content.includes("[achieved]"));
  assert(!content.includes("[failed]"));
  assert.deepEqual(app.drawerColors.filter(({ text }) => text === "●").slice(0, 2).map(({ color }) => color), ["success", "error"]);
  assert(lines.at(-2).includes("pending"));
  assert(lines.at(-1).includes("failed"));
});

test("regular mode does not fall back to an overlapping drawer", { timeout: 10000 }, async t => {
  const tui = { mode: "regular", showOverlay() { throw new Error("must not overlap"); } };
  const app = await open(t, [], [], undefined, tui);
  await app.run("/dolphin drawer");
  assert(app.notices.some(message => message.includes("fullscreen")));
  assert.equal(app.faux.state.callCount, 0);
});

test("drawer is unavailable outside interactive terminal mode", { timeout: 10000 }, async t => {
  const app = await open(t, []);
  await app.run("/dolphin drawer");
  assert(app.notices.some(message => message.includes("interactive terminal")));
  assert.equal(app.faux.state.callCount, 0);
});

const intend = (desireId, intention = "Write and verify answer.txt") => tools(call("dolphin_intend", { desireId, intention }));
const evaluate = (id, achieved = true, reason = "The read result confirms the expected content") => tools(call("dolphin_evaluate", { id, achieved, reason }));
const work = (value = "42") => [tools(call("write", { path: "answer.txt", content: value })), tools(call("read", { path: "answer.txt" }))];
const currentState = context => JSON.parse(context.messages.at(-1).content.split("\n")[1]);

async function compactHook(app) {
  const runner = app.session.extensionRunner;
  assert(runner, "Pi has an active extension runner");
  await runner.emit({ type: "session_before_compact", reason: "manual", willRetry: false,
    branchEntries: [], preparation: { messagesToSummarize: [] }, signal: new AbortController().signal });
}

test("compaction flushes beliefs with independent banks and readable prior traces", { timeout: 10000 }, async t => {
  const a = await open(t, [answer("work before compaction"), answer("work after compaction"), answer("work revised")], [], undefined, undefined, "work");
  await a.run("/belief Atlas bloqueado");
  assert.deepEqual((await a.state()).beliefs, ["Atlas bloqueado"]);
  assert.equal(callsToMemory.filter(x => x.bank === "work" && x.route === "/memories").length, 0);
  await a.run("Atlas");
  const trace = () => a.session.sessionManager.getBranch().filter(x => x.type === "custom" && x.customType === "bdi-beliefs-used");
  assert.deepEqual(trace()[0].data.texts, ["Atlas bloqueado"]);
  await compactHook(a);
  await a.run("Atlas");
  assert.deepEqual((await a.state()).beliefs, ["Atlas bloqueado"]);
  assert.equal(trace().at(-1).data.observations[0].sourceFactIds.length, 1);
  const b = await open(t, [answer("personal")], [], undefined, undefined, "personal");
  await b.run("/belief Atlas pronto");
  await compactHook(b);
  await b.run("Atlas");
  assert.deepEqual((await b.state()).beliefs, ["Atlas pronto"]);
  await a.run("/belief Atlas em andamento");
  await compactHook(a);
  await a.run("Atlas");
  assert.deepEqual((await a.state()).beliefs, ["Atlas em andamento"]);
  assert.deepEqual((await b.state()).beliefs, ["Atlas pronto"]);
  assert.deepEqual(trace()[0].data.texts, ["Atlas bloqueado"]);
  assert.equal(callsToMemory.filter(x => x.bank === "work" && x.route === "/memories").length, 2);
});

test("opt-in learning requests reusable confirmed facts during ordinary turns and sends them to the agent bank", { timeout: 10000 }, async t => {
  const previous = process.env.DOLPHIN_HINDSIGHT_LEARN;
  t.after(() => {
    if (previous === undefined) delete process.env.DOLPHIN_HINDSIGHT_LEARN;
    else process.env.DOLPHIN_HINDSIGHT_LEARN = previous;
  });
  const fact = "No repositório Atlas, a suíte roda com mise run test.";
  process.env.DOLPHIN_HINDSIGHT_LEARN = "1";
  const app = await open(t, [context => {
    const prompt = context.messages.at(-1).content;
    for (const text of ["regras de negócio", "procedimentos que funcionaram", "preferências ou instruções", "pedidos pontuais", "chame dolphin_learn antes de concluir", "mesmo sem um objetivo pendente"]) {
      assert(prompt.includes(text), text);
    }
    return tools(call("dolphin_learn", { evidence: fact }));
  }, answer("Registrado.")], [], undefined, undefined, "learn-policy");
  assert(app.originalTools.includes("dolphin_learn"));
  await app.run("Confirmei o comando da suíte do Atlas.");
  const calls = () => callsToMemory.filter(x => x.bank === app.bank && x.route === "/memories");
  assert.equal(calls().length, 0);
  await app.host.dispose();
  assert.deepEqual(calls()[0].body.items.map(x => x.content), [fact]);
});

test("learning guidance and tool stay out of the model turn without opt-in", { timeout: 10000 }, async t => {
  const previous = process.env.DOLPHIN_HINDSIGHT_LEARN;
  t.after(() => {
    if (previous === undefined) delete process.env.DOLPHIN_HINDSIGHT_LEARN;
    else process.env.DOLPHIN_HINDSIGHT_LEARN = previous;
  });
  process.env.DOLPHIN_HINDSIGHT_LEARN = "0";
  const app = await open(t, [context => {
    assert(!context.messages.at(-1).content.includes("chame dolphin_learn"));
    return answer("Entendido.");
  }], [], undefined, undefined, "learn-off");
  assert(!app.originalTools.includes("dolphin_learn"));
  await app.run("Confirmei uma convenção.");
});

test("Dolphin beta toggles a draft and applies only one confirmation when saving", { timeout: 10000 }, async t => {
  const previous = process.env.DOLPHIN_HINDSIGHT_LEARN;
  t.after(() => {
    if (previous === undefined) delete process.env.DOLPHIN_HINDSIGHT_LEARN;
    else process.env.DOLPHIN_HINDSIGHT_LEARN = previous;
  });
  process.env.DOLPHIN_HINDSIGHT_LEARN = "0";
  const app = await open(t, [], [], undefined, undefined, undefined, true);
  assert(!app.originalTools.includes("dolphin_learn"));
  app.customInputs.push(["\r", "\x1b"]);
  await app.run("/dolphin beta");
  assert.equal(app.confirmPrompts.length, 0);
  assert(!app.session.getActiveToolNames().includes("dolphin_learn"));
  assert.match(app.customFrames[0], /ctrl\+s\/s salvar.*sair/i);
  assert(!app.customFrames[0].includes("sair sem salvar"));
  assert(app.customFrames[1].includes("sair sem salvar"));
  assert(!app.customFrames[0].includes("Salvar alterações"));

  app.customInputs.push(["\r", "s"], ["\x1b"]);
  app.confirms.push(false);
  await app.run("/dolphin beta");
  assert.equal(app.confirmPrompts.length, 1);
  assert(!app.session.getActiveToolNames().includes("dolphin_learn"));

  app.customInputs.push(["s", "\r", "\r", "\r", "\x13"]);
  app.confirms.push(true);
  await app.run("/dolphin beta");
  assert.equal(app.confirmPrompts.length, 2, "only the two Save actions opened confirmations");
  assert.match(app.confirmPrompts.at(-1).message, /desativado → ativado/);
  assert(app.session.getActiveToolNames().includes("dolphin_learn"));
  assert(app.originalTools.every(name => app.session.getActiveToolNames().includes(name)));
  assert.equal(JSON.parse(await readFile(app.catalog, "utf8")).beta.automaticLearning, true);
  await app.host.newSession({});
  assert(app.session.getActiveToolNames().includes("dolphin_learn"));
  app.customInputs.push(["\x1b"]);
  await app.run("/dolphin beta");
  assert.equal(app.customInputs.length, 0);
});

test("a saved beta opt-out takes priority over an enabled terminal flag", { timeout: 10000 }, async t => {
  const previous = process.env.DOLPHIN_HINDSIGHT_LEARN;
  t.after(() => {
    if (previous === undefined) delete process.env.DOLPHIN_HINDSIGHT_LEARN;
    else process.env.DOLPHIN_HINDSIGHT_LEARN = previous;
  });
  process.env.DOLPHIN_HINDSIGHT_LEARN = "1";
  const app = await open(t, [], [], undefined, undefined, undefined, true);
  assert(app.originalTools.includes("dolphin_learn"));
  app.customInputs.push(["\r", "s"]);
  app.confirms.push(true);
  await app.run("/dolphin beta");
  assert(!app.session.getActiveToolNames().includes("dolphin_learn"));
  assert.equal(JSON.parse(await readFile(app.catalog, "utf8")).beta.automaticLearning, false);
  await app.host.newSession({});
  assert(!app.session.getActiveToolNames().includes("dolphin_learn"));
  app.customInputs.push(["\x1b"]);
  await app.run("/dolphin beta");
  assert.equal(app.customInputs.length, 0);
});

test("automatic review reads only the compacted text and reviews the unread tail on quit without a tool call", { timeout: 10000 }, async t => {
  const previous = process.env.DOLPHIN_HINDSIGHT_LEARN;
  t.after(() => {
    if (previous === undefined) delete process.env.DOLPHIN_HINDSIGHT_LEARN;
    else process.env.DOLPHIN_HINDSIGHT_LEARN = previous;
  });
  process.env.DOLPHIN_HINDSIGHT_LEARN = "1";
  const first = "Atlas usa mise run verify no CI.";
  const tail = "Atlas usa o ambiente staging para homologação.";
  let reviews = 0;
  const app = await open(t, [
    tools(call("read", { path: "fixture.md" })), answer("Entendido."), answer("Anotado."),
    context => {
      reviews++;
      const { dialogo } = JSON.parse(context.messages.find(message => message.role === "user").content);
      assert(dialogo.some(x => x.text.includes(first)));
      assert(!dialogo.some(x => x.text.includes(tail) || x.text.includes("bloco-privado") || x.text.includes("texto-do-arquivo")));
      assert(dialogo.some(x => x.role === "assistant" && x.leituraDeArquivoBemSucedidaNoTurno));
      return answer(JSON.stringify([first]));
    },
    context => {
      reviews++;
      const { dialogo, fatosJaRegistrados } = JSON.parse(context.messages.find(message => message.role === "user").content);
      assert(dialogo.some(x => x.text.includes(tail)));
      assert(!dialogo.some(x => x.text.includes(first)));
      assert(fatosJaRegistrados.includes(first));
      return answer(JSON.stringify([tail, first]));
    },
  ], [], undefined, undefined, "review-cut");
  await writeFile(join(app.temp, "fixture.md"), "texto-do-arquivo");
  await app.run(first + "\n```text\nbloco-privado\n```");
  await app.run(tail);
  const lastUser = app.session.sessionManager.getBranch().filter(x => x.type === "message" && x.message.role === "user").at(-1);
  const runner = app.session.extensionRunner;
  const compact = () => runner.emit({ type: "session_before_compact", reason: "manual", willRetry: false,
    branchEntries: [], preparation: { messagesToSummarize: [], firstKeptEntryId: lastUser.id }, signal: new AbortController().signal });
  await compact();
  await compact(); // Same boundary: don't re-send or use another model turn.
  assert.equal(reviews, 1);
  assert(app.notices.some(m => m.includes("1 enviados") && m.includes("0 aguardando envio")));
  await app.host.dispose();
  assert.equal(reviews, 2);
  assert.deepEqual(callsToMemory.filter(x => x.bank === app.bank && x.route === "/memories")
    .flatMap(x => x.body.items.map(fact => fact.content)), [first, tail]);
  assert.equal(app.session.sessionManager.getBranch().filter(x => x.customType === "dolphin-memory-review-cursor").length, 2);
});

test("a failed review keeps the cursor retryable and reports pending send", { timeout: 10000 }, async t => {
  const previous = process.env.DOLPHIN_HINDSIGHT_LEARN;
  t.after(() => {
    if (previous === undefined) delete process.env.DOLPHIN_HINDSIGHT_LEARN;
    else process.env.DOLPHIN_HINDSIGHT_LEARN = previous;
  });
  process.env.DOLPHIN_HINDSIGHT_LEARN = "1";
  const fact = "Atlas valida mudanças com mise run validate.";
  const app = await open(t, [answer("Entendido."), answer("not json"), answer(JSON.stringify([fact]))], [], undefined, undefined, "review-retry");
  await app.run(fact);
  await compactHook(app);
  const history = () => app.session.sessionManager.getBranch().filter(x => x.type === "custom");
  assert(!history().some(x => x.customType === "dolphin-memory-review-cursor"));
  assert(app.notices.some(m => m.includes("ainda não revisada")));
  fail = "/memories";
  try { await compactHook(app); } finally { fail = ""; }
  assert.equal(history().filter(x => x.customType === "dolphin-memory-review-cursor").length, 1);
  assert(app.notices.some(m => m.includes("1 aguardando envio")));
  await app.host.dispose();
  assert(history().some(x => x.customType === "bdi-hindsight-batch" && x.data.value.done));
});

test("quit flushes the pending batches without needing a context summary or an LLM turn", { timeout: 10000 }, async t => {
  const app = await open(t, [], [], undefined, undefined, "quit-flush");
  for (let i = 0; i < 21; i++) await app.run("/belief Evidence " + i);
  const writes = () => callsToMemory.filter(x => x.bank === app.bank && x.route === "/memories");
  assert.equal(writes().length, 0);
  await app.host.dispose();
  assert.deepEqual(writes().map(x => x.body.items.length), [20, 1]);
  const branch = app.session.sessionManager.getBranch();
  assert.equal(branch.filter(x => x.type === "custom" && x.customType === "bdi-hindsight-batch" && x.data.value.done).length, 2);
  assert.equal(branch.some(x => x.type === "compaction"), false);
  assert.equal(app.faux.state.callCount, 0);
  assert.deepEqual(app.errors, []);
});

test("reload leaves memory pending; quit retries consolidation without sending retained evidence again", { timeout: 10000 }, async t => {
  const app = await open(t, [], [], undefined, undefined, "quit-retry");
  await app.run("/belief Evidence to retry");
  const flush = reason => app.session.extensionRunner.emit({ type: "session_shutdown", reason });
  const writes = () => callsToMemory.filter(x => x.bank === app.bank && x.route === "/memories");
  await flush("reload");
  assert.equal(writes().length, 0);
  fail = "/consolidate";
  try { await flush("quit"); } finally { fail = ""; }
  assert.equal(writes().length, 1);
  const branch = () => app.session.sessionManager.getBranch().filter(x => x.type === "custom" && x.customType === "bdi-hindsight-batch");
  assert.equal(branch().at(-1).data.value.retained, true);
  assert.equal(branch().at(-1).data.value.done, undefined);
  await app.host.dispose();
  assert.equal(writes().length, 1);
  assert.equal(branch().at(-1).data.value.done, true);
});

test("replacing the session flushes the outgoing agent's bank", { timeout: 10000 }, async t => {
  const app = await open(t, [], [], undefined, undefined, "quit-replace");
  await app.run("/belief Outgoing session evidence");
  const previous = app.session.sessionManager.getSessionId();
  assert.equal((await app.host.newSession({})).cancelled, false);
  assert.notEqual(app.session.sessionManager.getSessionId(), previous);
  assert.equal(callsToMemory.filter(x => x.bank === app.bank && x.route === "/memories").length, 1);
});

test("Pi /compact path reaches Hindsight and keeps native summary", { timeout: 10000 }, async t => {
  const app = await open(t, [answer("First reply."), answer("Second reply."), answer("Native summary."), answer("Native prefix.")], [], undefined, undefined, "native");
  await app.run("First message about Atlas.");
  await app.run("Second message about Atlas.");
  await app.run("/belief Atlas locked.");
  assert.equal(callsToMemory.filter(x => x.bank === "native" && x.route === "/memories").length, 0);
  const result = await app.session.compact();
  assert.match(result.summary, /Native summary\./);
  assert.equal(callsToMemory.filter(x => x.bank === "native" && x.route === "/memories").length, 1);
  assert.equal(app.session.sessionManager.getBranch().at(-1).type, "compaction");
});

test("Pi's native compact runs the opt-in review before its own summary", { timeout: 10000 }, async t => {
  const previous = process.env.DOLPHIN_HINDSIGHT_LEARN;
  t.after(() => {
    if (previous === undefined) delete process.env.DOLPHIN_HINDSIGHT_LEARN;
    else process.env.DOLPHIN_HINDSIGHT_LEARN = previous;
  });
  process.env.DOLPHIN_HINDSIGHT_LEARN = "1";
  const fact = "No Atlas, rode mise run check antes de publicar.";
  const app = await open(t, [
    answer("Recebido."), answer("Segundo turno."),
    context => {
      const { dialogo } = JSON.parse(context.messages.find(x => x.role === "user").content);
      assert(dialogo.some(x => x.text.includes(fact)));
      return answer(JSON.stringify([fact]));
    },
    answer("Native summary."),
    answer("Native prefix."),
  ], [], undefined, undefined, "native-review");
  await app.run(fact);
  await app.run("Agora outra pergunta para criar um turno posterior.");
  const result = await app.session.compact();
  assert.match(result.summary, /Native summary/);
  assert(app.notices.some(x => x.includes("1 fato(s) registrado(s)") && x.includes("1 enviados")));
  assert.deepEqual(callsToMemory.filter(x => x.bank === app.bank && x.route === "/memories")
    .flatMap(x => x.body.items.map(f => f.content)), [fact]);
});

test("Pi agent menu creates, switches, resumes and removes isolated profiles", { timeout: 10000 }, async t => {
  const app = await open(t, [answer("work output"), answer("personal output"), answer("work again")], [], undefined, undefined, undefined, true);
  const first = app.session.sessionManager.getSessionId();
  assert.equal(app.footer.has("bdi-agent"), false);
  process.env.BDI_TEST_PROVISION_KEY = "synthetic-test-key";
  t.after(() => { delete process.env.BDI_TEST_PROVISION_KEY; });
  app.selections.push("Conectar Hindsight", "Informar URL ou credencial");
  app.inputs.push("http://127.0.0.1:9911", "BDI_TEST_PROVISION_KEY");
  await app.run("/agents");
  app.selections.push("Criar agente");
  app.inputs.push("empresa-x");
  app.confirms.push(true);
  await app.run("/agents");
  assert.equal(app.footer.has("bdi-agent"), false);
  assert.notEqual(app.session.sessionManager.getSessionId(), first, app.notices.join(" | "));
  await app.run("/belief Atlas confidencial da empresa");
  await app.run("Reveja Atlas da empresa");
  const oldFile = app.session.sessionManager.getSessionFile();
  await compactHook(app);
  app.inputs.push("pessoal");
  app.confirms.push(false);
  await app.run("/agents create");
  assert.equal(app.session.sessionManager.getSessionFile(), oldFile);
  const catalog = JSON.parse(await readFile(app.catalog, "utf8"));
  const workBank = catalog.profiles.find(x => x.id === "empresa-x").bank;
  const personalBank = catalog.profiles.find(x => x.id === "pessoal").bank;
  assert.notEqual(workBank, personalBank);
  assert(catalog.profiles.every(profile => !("responsibility" in profile)));
  assert(!JSON.stringify(catalog).includes("synthetic-test-key"));
  for (const [bank, agent] of [[workBank, "empresa-x"], [personalBank, "pessoal"]]) {
    const writes = callsToMemory.filter(x => x.bank === bank && (x.method === "PUT" || x.method === "PATCH"));
    assert.deepEqual(writes.map(x => x.method), ["PUT", "PATCH"]);
    assert.equal(writes[0].body.name, agent);
    assert(writes.every(x => x.auth === "Bearer synthetic-test-key"));
  }
  app.selections.push("Escolher agente", "pessoal");
  await app.run("/agents");
  assert.notEqual(app.session.sessionManager.getSessionFile(), oldFile);
  assert.equal(app.footer.has("bdi-agent"), false);
  assert.deepEqual(app.nativeFooter.render(100), [
    "~/project (main) • <accent>Dolphin · pessoal</accent>",
    "1.4% • test-model",
    "Other extension",
  ]);
  app.session.sessionManager.appendSessionInfo("Título escolhido");
  assert.equal(app.nativeFooter.render(100)[0], "~/project (main) • Título escolhido");
  assert(!JSON.stringify(app.session.messages).includes("confidencial"));
  await app.run("Reveja Atlas pessoal");
  assert.deepEqual((await app.state()).beliefs, []);
  assert(callsToMemory.some(x => x.bank === personalBank && x.route === "/memories/recall"));
  assert(!callsToMemory.some(x => x.bank === personalBank && JSON.stringify(x.body).includes("confidencial")));
  await app.host.switchSession(oldFile);
  assert.equal(app.footer.has("bdi-agent"), false);
  await app.run("Reveja Atlas da empresa");
  assert.deepEqual((await app.state()).beliefs, ["Atlas confidencial da empresa"]);
  const status = app.session.messages.findLast(m => m.role === "custom" && m.customType === "bdi");
  assert.match(status.content, /Agente: empresa-x/);
  app.inputs.push("empresa-x");
  await app.run("/agents create");
  assert(app.notices.some(x => x.includes("Esse ID já existe")));
  app.confirms.push(false, true);
  await app.run("/agents remove empresa-x");
  assert(JSON.parse(await readFile(app.catalog, "utf8")).profiles.some(x => x.id === "empresa-x"));
  await app.run("/agents remove empresa-x");
  assert(!JSON.parse(await readFile(app.catalog, "utf8")).profiles.some(x => x.id === "empresa-x"));
  assert.equal(app.footer.has("bdi-agent"), false);
  assert(memoryBanks.get(workBank).observations.length, "remote bank unchanged");
  assert.deepEqual((await app.state()).beliefs, []);
  await app.run("/agents use empresa-x");
  assert(app.notices.some(x => x.includes("Agente não encontrado")));
  assert.equal(app.session.sessionManager.getSessionFile(), oldFile);
});

test("Hindsight setup recognizes the official local API without asking for its URL", { timeout: 10000 }, async t => {
  const app = await open(t, [], [], undefined, undefined, undefined, true);
  localState = "ready";
  try {
    app.selections.push("Usar Hindsight local detectado (porta 8888)");
    await app.run("/agents connect");
    assert.deepEqual(JSON.parse(await readFile(app.catalog, "utf8")).connection, { url: "http://127.0.0.1:8888" });
  } finally { localState = "offline"; }
});
test("local detection distinguishes missing or foreign services from unready Hindsight", async () => {
  try {
    for (const [state, expected] of [["offline", "unknown"], ["unrelated", "unknown"], ["unready", "unready"], ["ready", "ready"]]) {
      localState = state;
      assert.equal(await detectLocalHindsight(), expected);
    }
  } finally { localState = "offline"; }
});
test("installation guide uses a fixed official URL and handles a missing browser", async () => {
  const calls = [];
  for (const platform of ["darwin", "linux", "win32"]) {
    assert.equal(await openHindsightGuide(async (cmd, args) => { calls.push([cmd, ...args]); return { code: 0 }; }, platform), true);
  }
  assert.deepEqual(calls, [
    ["open", HINDSIGHT_INSTALL_GUIDE], ["xdg-open", HINDSIGHT_INSTALL_GUIDE],
    ["rundll32.exe", "url.dll,FileProtocolHandler", HINDSIGHT_INSTALL_GUIDE],
  ]);
  assert.equal(await openHindsightGuide(async () => { throw Error("no browser"); }, "linux"), false);
});

test("provisioning failure retries the same bank and preserves preexisting profiles", { timeout: 10000 }, async t => {
  const app = await open(t, [], [], undefined, undefined, undefined, true);
  const legacy = { uid: randomUUID(), id: "legado", responsibility: "Legacy", url: "https://old.example", bank: "old-bank", keyEnv: "OLD_KEY" };
  await writeFile(app.catalog, JSON.stringify({ version: 1, profiles: [legacy] }));
  app.selections.push("Informar URL ou credencial");
  app.inputs.push("http://127.0.0.1:9911", "", "novo");
  fail = "/config";
  try { await app.run("/agents create"); } finally { fail = ""; }
  let catalog = JSON.parse(await readFile(app.catalog, "utf8"));
  const bank = catalog.profiles.find(x => x.id === "novo").bank;
  assert(catalog.profiles.find(x => x.id === "novo").provisioning);
  await app.run("/agents use novo");
  assert(app.notices.some(x => x.includes("Agente não encontrado")));
  app.inputs.push("novo");
  await app.run("/agents create");
  catalog = JSON.parse(await readFile(app.catalog, "utf8"));
  assert.equal(catalog.profiles.find(x => x.id === "novo").bank, bank);
  assert.equal(catalog.profiles.find(x => x.id === "novo").provisioning, undefined);
  assert.deepEqual(catalog.profiles.find(x => x.id === "legado"), legacy);
  assert.equal(callsToMemory.filter(x => x.bank === bank && x.method === "PUT").length, 2);
});

test("legacy SQLite is untouched and failed consolidation retries without re-retaining", { timeout: 10000 }, async t => {
  const app = await open(t, []);
  const path = join(app.temp, ".pi", "bdi.sqlite");
  await mkdir(join(app.temp, ".pi"));
  await writeFile(path, "legacy");
  await app.run("/belief Fact to retain");
  fail = "/consolidate";
  try { await compactHook(app); } finally { fail = ""; }
  assert(app.notices.some(x => x.includes("nova tentativa")));
  assert.deepEqual((await app.state()).beliefs, ["Fact to retain"]);
  await compactHook(app);
  assert.equal(callsToMemory.filter(x => x.bank === app.bank && x.route === "/memories").length, 1);
  assert.equal(await readFile(path, "utf8"), "legacy");
  assert.equal(app.faux.state.callCount, 0);
});

test("current intention sits beside Working, leaving only desires below the editor", { timeout: 10000 }, async t => {
  const app = await open(t, [intend("d1", "Active work"), () => {
    assert.deepEqual(app.intentionWidgets.at(-1), {
      lines: ["Unrelated goal"], options: { placement: "belowEditor" },
    });
    assert.equal(app.workingMessages.at(-1), "Working… · <accent>i4</accent>");
    assert(!app.intentionWidgets.at(-1).lines[0].includes("Do the work"), "adopted desires leave the displayed list");
    return evaluate("d1");
  }, () => {
    assert.deepEqual(app.intentionWidgets.at(-1).lines, ["Unrelated goal"]);
    assert.equal(app.workingMessages.at(-1), "Working… · <accent>i3</accent>");
    return evaluate("i3");
  }, evaluate("d2")]);
  assert.equal(app.intentionWidgets.at(-1).lines, undefined);
  await app.run("/dolphin stop");
  await app.run("/desire Do the work");
  assert.deepEqual(app.intentionWidgets.at(-1).lines, ["Do the work"]);
  await app.run("/desire Unrelated goal");
  await app.run("/intention Manual work");
  assert.deepEqual(app.intentionWidgets.at(-1).lines, ["Do the work · Unrelated goal"]);
  assert.equal(app.workingMessages.at(-1), undefined, "paused work restores the default label");
  await app.run("/dolphin run");
  assert.equal(app.intentionWidgets.at(-1).lines, undefined);
  assert.equal(app.workingMessages.at(-1), undefined, "completed work restores the default label");
});

test("status renders readable sections instead of JSON and preserves evaluation details", { timeout: 10000 }, async t => {
  const app = await open(t, [intend("d1", "Check the result"), evaluate("i2"), evaluate("d1")]);
  await app.run("/belief Use PostgreSQL");
  await app.run("/desire Verify the result");
  const snapshot = await app.state();
  const message = app.session.messages.findLast(m => m.role === "custom" && m.customType === "bdi");
  assert(message.content.startsWith("## Dolphin · aguardando"));
  assert(message.content.includes("## Memória\n- Use PostgreSQL"));
  assert(message.content.includes("## Objetivos\n—"));
  assert(!message.content.includes("Verify the result"));
  assert.equal(snapshot.desires[0].status, "achieved");
  assert(message.content.includes("## Compromissos\n- [i2 · achieved → d1] Check the result"));
  assert(message.content.includes("Avaliação (1/2): The read result confirms the expected content"));
  assert(message.content.includes("## Evidências\n—"));
  assert.throws(() => JSON.parse(message.content));
  const rendered = new CustomMessageComponent(message, app.statusRenderer).render(100).join("\n");
  assert(!rendered.includes("[bdi]"), "status should render its sections without the custom-message wrapper");
  assert(!rendered.includes('"beliefs":'), "status must not show serialized state");
  assert(rendered.includes("Use PostgreSQL"));
  await app.run("/dolphin stop");
  await app.state();
  const paused = app.session.messages.findLast(m => m.role === "custom" && m.customType === "bdi");
  assert.match(paused.content, /## Dolphin · pausado[\s\S]*Interrompido pelo usuário\./);
  assert.equal(snapshot.paused, false, "previous reports keep their original snapshot");
});

test("no BDI panel or status header is rendered", { timeout: 10000 }, async t => {
  const app = await open(t, [answer("Done.")]);
  await app.run("Hello");
  await app.run("/dolphin stop");
  await app.run("/dolphin run");
  assert.deepEqual(app.widgets, []);
  assert(app.intentionWidgets.every(widget => widget.lines === undefined));
});

test("beliefs only display on status but still enter ordinary prompts without starting work", { timeout: 10000 }, async t => {
  const app = await open(t, [context => {
    assert.deepEqual(currentState(context).beliefs, ["Use PostgreSQL"]);
    return answer("I will consider PostgreSQL.");
  }]);
  await app.run("/belief Use PostgreSQL");
  assert.equal(app.faux.state.callCount, 0);
  assert(app.intentionWidgets.every(widget => widget.lines === undefined));
  await app.run("What database should I use?");
  assert.equal(app.faux.state.callCount, 1);
  assert(!app.session.messages.some(message => message.role === "custom" && message.customType === "bdi"),
    "full state is not automatically displayed after a run");
  assert.deepEqual((await app.state()).beliefs, ["Use PostgreSQL"]);
  assert.deepEqual(app.session.getActiveToolNames(), app.originalTools);
});

test("a desire starts work and its linked intention remains available in status after completion", { timeout: 10000 }, async t => {
  const app = await open(t, [intend("d1"), ...work(), evaluate("d1")]);
  await app.run("/desire Create answer.txt containing 42 and verify it");
  const state = await app.state();
  assert.equal(await readFile(join(app.temp, "answer.txt"), "utf8"), "42");
  assert.equal(state.desires[0].status, "achieved");
  assert.equal(state.intentions[0].status, "achieved");
  assert.equal(state.intentions[0].desireId, "d1");
  assert(state.observations.some(o => o.startsWith("read:") && o.includes("42")));
  assert.deepEqual(state.beliefs, [], "raw outputs are not promoted to user beliefs");
  assert.equal(app.intentionWidgets.at(-1).lines, undefined);
  assert.equal(app.faux.getPendingResponseCount(), 0);
});

test("a user intention starts work without inventing a desire", { timeout: 10000 }, async t => {
  const app = await open(t, [...work(), evaluate("i1")]);
  await app.run("/intention Write and verify answer.txt containing 42");
  const state = await app.state();
  assert.equal(state.intentions[0].status, "achieved");
  assert.equal(state.intentions[0].desireId, undefined);
  assert.deepEqual(state.desires, []);
});

test("user updates enter a running native loop without restarting or interrupting its tool", { timeout: 10000 }, async t => {
  let started;
  let release;
  const ready = new Promise(resolve => { started = resolve; });
  const waitTool = pi => pi.registerTool({ name: "probe_wait", label: "Wait", description: "Wait for user updates",
    parameters: { type: "object", properties: {} }, execute: async () => {
      started();
      await new Promise(resolve => { release = resolve; });
      return { content: [{ type: "text", text: "Original tool completed" }], details: {} };
    } });
  let checked = false;
  const app = await open(t, [tools(call("probe_wait", {})), context => {
    const state = currentState(context);
    assert.deepEqual(state.beliefs, ["Use PostgreSQL", "Preserve the API"]);
    assert.equal(state.desires[0].text, "Write answer.txt containing 42");
    assert.equal(state.intentions[0].text, "Read the result before finishing");
    checked = true;
    return intend("d1");
  }, ...work(), evaluate("d1"), evaluate("i2")], [waitTool]);
  let starts = 0;
  app.session.subscribe(event => { if (event.type === "agent_start") starts++; });
  await app.run("/belief Use PostgreSQL");
  const running = app.run("Inspect the project");
  await ready;
  await app.session.prompt("/belief Preserve the API");
  await app.session.prompt("/desire Write answer.txt containing 42");
  await app.session.prompt("/intention Read the result before finishing");
  assert.equal(app.faux.state.callCount, 1);
  assert.equal(app.session.isIdle, false);
  assert.equal(app.workingMessages.at(-1), "Working… · <accent>i2</accent>");
  release();
  await running;
  assert(checked);
  assert.equal(starts, 1, "updates should steer the native run, not replace it");
  const state = await app.state();
  assert(state.desires.every(item => item.status === "achieved"));
  assert(state.intentions.every(item => item.status === "achieved"));
});

test("a decision generated before a user update cannot complete the updated work", { timeout: 10000 }, async t => {
  let started;
  let release;
  const ready = new Promise(resolve => { started = resolve; });
  const app = await open(t, [intend("d1"), ...work(), async () => {
    started();
    await new Promise(resolve => { release = resolve; });
    return evaluate("d1");
  }, context => {
    const state = currentState(context);
    assert.deepEqual(state.beliefs, ["Content must be exactly 42"]);
    assert.equal(state.desires[0].status, "active");
    assert.equal(state.desires[0].attempts, 0);
    return evaluate("d1");
  }]);
  const running = app.run("/desire Write answer.txt containing 42");
  await ready;
  await app.session.prompt("/belief Content must be exactly 42");
  release();
  await running;
  assert.equal((await app.state()).desires[0].status, "achieved");
  assert(app.session.messages.some(m => m.role === "toolResult" && m.isError && m.toolName === "dolphin_evaluate"));
});

test("finishing an intention does not silently finish its desire", { timeout: 10000 }, async t => {
  let checked = false;
  const app = await open(t, [intend("d1"), ...work(), evaluate("i2"), answer("The intention is complete."), context => {
    const state = currentState(context);
    assert.equal(state.intentions[0].status, "achieved");
    assert.equal(state.desires[0].status, "active");
    checked = true;
    return evaluate("d1");
  }]);
  await app.run("/desire Write and verify answer.txt");
  assert(checked);
  assert.equal((await app.state()).desires[0].status, "achieved");
});

test("multiple queued items continue after one fails, preserving manual beliefs", { timeout: 10000 }, async t => {
  const app = await open(t, [intend("d1"), ...work("41"), evaluate("d1", false, "Wrong value"),
    ...work("40"), evaluate("d1", false, "Still wrong"), ...work(), evaluate("i2")]);
  await app.run("/dolphin stop");
  await app.run("/belief Never discard this belief");
  await app.run("/desire Write 42");
  await app.run("/intention Independently check the file");
  assert.equal(app.faux.state.callCount, 0);
  await app.run("/dolphin run");
  const state = await app.state();
  assert.equal(state.desires[0].status, "failed");
  assert.equal(state.desires[0].attempts, 2);
  assert.equal(state.intentions.find(i => i.desireId === "d1").status, "failed");
  assert.equal(state.intentions.find(i => i.id === "i2").status, "achieved");
  assert.deepEqual(state.beliefs, ["Never discard this belief"]);
});

for (const command of ["stop", "escape"]) {
  test(`cancellation keeps pending work paused until explicit resume (${command})`, { timeout: 10000 }, async t => {
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    const waitTool = pi => pi.registerTool({ name: "probe_wait", label: "Wait", description: "Cancellation fixture",
      parameters: { type: "object", properties: {} }, execute: async (_id, _params, signal) => new Promise(resolve => {
        signal.addEventListener("abort", () => resolve({ content: [{ type: "text", text: "Cancelled" }], details: {} }), { once: true });
        started();
      }) });
    const app = await open(t, [tools(call("probe_wait", {}))], [waitTool]);
    const running = app.run("/intention Wait, then write and verify answer.txt");
    await ready;
    if (command === "stop") await app.session.prompt("/dolphin stop");
    else await app.session.abort();
    await running;
    assert.equal((await app.state()).paused, true);
    await app.run("/belief Resume must preserve this fact");
    assert.equal(app.faux.state.callCount, 1);
    app.faux.appendResponses([...work(), evaluate("i1")]);
    await app.run("/dolphin run");
    const state = await app.state();
    assert.equal(state.paused, false);
    assert.equal(state.intentions[0].status, "achieved");
    assert.deepEqual(state.beliefs, ["Resume must preserve this fact"]);
  });
}

test("pending work cannot create an unbounded context-only loop", { timeout: 10000 }, async t => {
  const app = await open(t, Array.from({ length: 21 }, () => answer("Still thinking.")));
  await app.run("/intention Do the work");
  const state = await app.state();
  assert.equal(state.paused, true);
  assert(state.reason.includes("20 turnos"));
  assert.equal(state.intentions[0].status, "pending");
  assert.equal(app.faux.state.callCount, 20);
});

test("invalid commands and missing IDs do not change BDI items", { timeout: 10000 }, async t => {
  const app = await open(t, [intend("d404"), tools(call("dolphin_intend", { desireId: "d1", intention: "   " })),
    intend("d1"), evaluate("i404"), evaluate("d1")]);
  for (const command of ["/desire", "/belief", "/intention   ", "/dolphin unknown hello"]) await app.run(command);
  assert.equal(app.notices.length, 4);
  assert.deepEqual((await app.state()).intentions, []);
  await app.run("/desire Do the work");
  assert.equal((await app.state()).intentions.length, 1);
  assert.equal(app.session.messages.filter(m => m.role === "toolResult" && m.isError).length, 3);
});

for (const reverse of [false, true]) {
  test(`mixed transitions and effects pause before any write (reverse=${reverse})`, { timeout: 10000 }, async t => {
    const calls = [call("dolphin_evaluate", { id: "i1", achieved: true, reason: "done" }), call("write", { path: "forbidden.txt", content: "no" })];
    const app = await open(t, [tools(...(reverse ? calls.reverse() : calls))]);
    await app.run("/intention Do the work");
    assert.equal((await app.state()).paused, true);
    await assert.rejects(readFile(join(app.temp, "forbidden.txt")), { code: "ENOENT" });
  });
}
