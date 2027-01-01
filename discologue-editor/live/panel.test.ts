import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { closers, openEditor, png, server, signIn, startGame, waitFor } from "./people";

const godot = process.env.GODOT;
/** Put there by `./discocli check-live`. */
const plugin = fileURLToPath(new URL("../../godot/addons/discologue", import.meta.url));

/** Uses the panel in the Godot editor like a person would, and prints what it says each time. */
const driver = `@tool
extends EditorPlugin

var panel: Node

func _enter_tree() -> void:
	use_panel.call_deferred()

func tell(when: String) -> void:
	var shown := []
	for control in panel.get_children():
		if control.visible and control.text:
			shown.append(control.text)
	print("PANEL ", JSON.stringify([when, shown]))

func act() -> void:
	panel.get_node("Act").pressed.emit()

func pick(index: int) -> void:
	panel.get_node("Sources").select(index)
	panel.get_node("Sources").item_selected.emit(index)

func done() -> void:
	while panel.get_node("Act").text == "Cancel":
		await get_tree().process_frame

func use_panel() -> void:
	var files := EditorInterface.get_resource_filesystem()
	while files.is_scanning() or not panel:
		await get_tree().process_frame
		panel = get_tree().root.find_children("*", "DiscoPanel", true, false).pop_front()
	panel.get_parent().current_tab = panel.get_index()
	if OS.get_environment("DRIVE") == "again":
		tell("looking")
		await done()
		tell("found")
		pick(1)
		act()
		await done()
		tell("other release")
		panel.get_node("SignOut").pressed.emit()
		await done()
		tell("signed out")
		get_tree().quit()
		return
	tell("start")
	act()
	tell("signing in")
	act()
	await done()
	tell("cancelled")
	act()
	await done()
	tell("signed in")
	act()
	tell("pulling")
	await done()
	tell("pulled")
	while files.is_scanning() or not (FileAccess.file_exists("res://discologue/disco_state.gd") and ResourceLoader.exists("res://discologue/portraits/mara.png")):
		await get_tree().process_frame
	act()
	await done()
	tell("pulled again")
	pick(2)
	act()
	await done()
	tell("release")
	panel.get_node("Remove").pressed.emit()
	tell("removed")
	print("LEFT ", JSON.stringify(DirAccess.get_files_at("res://discologue/conversations")))
	get_tree().quit()
`;

const game = `extends SceneTree

func _initialize() -> void:
	await process_frame
	var run := Discologue.start(load("res://discologue/conversations/dockside.disco"))
	await process_frame
	var passage := run.passage
	print("GAME ", JSON.stringify([passage.text, passage.voice.name, passage.voice.portrait.get_width(), Discologue.get_value(load("res://discologue/disco_state.gd").Voices.mara.TRUST)]))
	quit()
`;

test.skipIf(!godot)("signs in and Pulls from the Godot editor", async () => {
  const folder = await mkdtemp(join(tmpdir(), "discologue-panel-"));
  closers.push(() => void rm(folder, { recursive: true, force: true, maxRetries: 5 }));

  const pia = await signIn("Pia");
  const { teamId, conversationId } = await startGame(pia);
  const { gameId } = pia.view.data.games[0];
  const editor = openEditor(pia, conversationId);
  await waitFor(() => expect(editor.nodes()).toHaveLength(1));
  const voiceId = (await editor.createVoice({ name: "Mara", color: "#e6bb62", portrait: png(8, 6) }))!;
  await editor.createStateVariable({ name: "trust", type: "number", scope: "character", voiceId, defaultValue: 1.5 });
  editor.setNode(editor.nodes()[0].id, { voiceId, text: "Mind the step." });
  await waitFor(() => expect(editor.open()).toMatchObject({
    saving: "saved", graph: { nodes: [{ voiceId, text: "Mind the step." }], stateVariables: [{ name: "trust" }] },
  }));

  // The first Game Release has only that one, and the second has both.
  const release = (name?: string) =>
    pia.ask.makeGameRelease({ gameId, name, notes: undefined, teamReleaseIds: [], releaseNowTeamIds: [teamId] });
  await release("Demo");
  await pia.ask.createConversation({ teamId, name: "Lighthouse" });
  await release();

  // Stands in for Clerk, and lets everyone in as Pia.
  const asked: string[] = [];
  let challenge = "";
  const accounts = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://localhost");
    asked.push(url.pathname);
    if (url.pathname === "/oauth/authorize") {
      const ask = (name: string) => url.searchParams.get(name)!;
      challenge = ask("code_challenge");
      const back = `${ask("redirect_uri")}?${new URLSearchParams({ code: "c0de", state: ask("state") })}`;
      response.writeHead(302, { location: back }).end();
      return;
    }
    let body = "";
    for await (const chunk of request) body += chunk;
    const verifier = new URLSearchParams(body).get("code_verifier") ?? "";
    const allowed = url.pathname !== "/oauth/token" || createHash("sha256").update(verifier).digest("base64url") === challenge;
    response.writeHead(allowed ? 200 : 400, { "content-type": "application/json" })
      .end(JSON.stringify({ access_token: pia.token, refresh_token: "again", expires_in: 3600 }));
  }).listen(0, "127.0.0.1");
  closers.push(() => accounts.close());
  await waitFor(() => expect(accounts.listening).toBe(true));

  const write = async (path: string, text: string) => {
    await mkdir(join(folder, path, ".."), { recursive: true });
    await writeFile(join(folder, path), text);
  };
  await cp(plugin, join(folder, "project/addons/discologue"), { recursive: true });
  await write("project/project.godot", `config_version=5
[application]
config/name="Panel"
config/features=PackedStringArray("4.5")
[editor_plugins]
enabled=PackedStringArray("res://addons/driver/plugin.cfg")
`);
  // Godot crashes when it quits after finding a plugin for the first time.
  await write("project/.godot/extension_list.cfg", "res://addons/discologue/discologue.gdextension\n");
  await write("project/addons/driver/plugin.cfg", `[plugin]\nname="Driver"\ndescription=""\nauthor=""\nversion="1"\nscript="driver.gd"\n`);
  await write("project/addons/driver/driver.gd", driver);
  await write("project/game.gd", game);
  // What Godot opens links with. The first time, nobody goes on in the browser.
  await write("bin/xdg-open", `#!/bin/sh\nif [ -f "${folder}/opened" ]; then curl -sL "$1" > "${folder}/page"; fi\ntouch "${folder}/opened"\n`);
  // What it moves files to the trash with, as there's none for temporary folders.
  await write("bin/gio", `#!/bin/sh\n[ "$1" = trash ] && mkdir -p "${folder}/trash" && mv "$2" "${folder}/trash"\n`);
  for (const name of ["xdg-open", "gio"]) await chmod(join(folder, "bin", name), 0o755);

  const run = async (drive: string, label: string, ...options: string[]) => {
    const { DISPLAY: _, WAYLAND_DISPLAY: __, ...env } = process.env;
    const child: ChildProcess = spawn(godot!, ["--headless", "--path", join(folder, "project"), ...options], {
      env: {
        ...env, DRIVE: drive, PATH: `${join(folder, "bin")}:${env.PATH}`,
        XDG_CONFIG_HOME: join(folder, "config"), XDG_DATA_HOME: join(folder, "data"), XDG_CACHE_HOME: join(folder, "cache"),
        DISCOLOGUE_URI: server.uri, DISCOLOGUE_DATABASE: server.database, DISCOLOGUE_CLIENT_ID: "plugin",
        DISCOLOGUE_ISSUER: `http://127.0.0.1:${(accounts.address() as AddressInfo).port}`,
      },
    });
    let output = "";
    child.stdout!.on("data", (chunk) => (output += chunk));
    child.stderr!.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), 40_000);
    const code = await new Promise((resolve) => child.on("close", resolve));
    clearTimeout(timer);
    expect(code, output).toBe(0);
    const lines = output.split("\n").filter((line) => line.startsWith(`${label} `));
    // It's in the time zone of this computer.
    const said = lines.map((line) => JSON.parse(line.slice(label.length + 1).replaceAll(/\(\d{4}-\d\d-\d\d \d\d:\d\d, Pia\)/g, "(then, Pia)")));
    return { output, said };
  };

  const { said, output } = await run("", "PANEL", "--editor");
  const signedOut = ["Sign in to Pull your Game's Conversations into this project.", "Sign in"];
  const linked = ['This project has Latest of "Harbor Lights".', "Latest", "Pull", "Sign out"];
  const [first, second] = ["Game Release 1: Demo (then, Pia)", "Game Release 2 (then, Pia)"];
  const onFirst = [`This project has Game Release 1 of "Harbor Lights".\nThere's a newer one: ${second}.`, first, "Pull", "Sign out"];
  expect(said, output).toEqual([
    ["start", signedOut],
    ["signing in", ["Go on in your browser.", "Cancel"]],
    ["cancelled", [...signedOut, "Signing in was cancelled."]],
    ["signed in", ["Which Game is this project for?", "Harbor Lights", "Pull", "Sign out"]],
    ["pulling", ["Pulling…", "Cancel"]],
    ["pulled", [...linked, 'Pulled Latest of "Harbor Lights".\nNew: dockside, lighthouse.']],
    ["pulled again", [...linked, 'Pulled Latest of "Harbor Lights".\nNo Conversation has changed.']],
    ["release", [
      ...onFirst,
      'Pulled Game Release 1 of "Harbor Lights".\nNo Conversation has changed.\n' +
        "These files are for Conversations that aren't in Game Release 1. Until you remove them, an exported game has them too: conversations/lighthouse.disco.",
      "Remove these files",
    ]],
    ["removed", [...onFirst, "Moved those files to the trash."]],
  ]);
  expect(output).toContain('LEFT ["dockside.disco","dockside.disco.uid"]');
  expect((await readdir(join(folder, "trash"))).sort()).toEqual(["lighthouse.disco", "lighthouse.disco.uid"]);
  expect(await readFile(join(folder, "page"), "utf8")).toContain("You're signed in.");
  // The editor's constants, and what a game gets from the files.
  expect(output).not.toMatch(/ERROR|panicked/);
  expect((await run("", "GAME", "--script", "res://game.gd")).said).toEqual([["Mind the step.", "Mara", 8, 1.5]]);

  // Opened again, it looks up what there is by itself.
  const again = await run("again", "PANEL", "--editor");
  expect(again.said, again.output).toEqual([
    ["looking", ["Looking for Game Releases…", "Cancel"]],
    ["found", onFirst],
    ["other release", [`This project has Game Release 2 of "Harbor Lights".`, second, "Pull", "Sign out", 'Pulled Game Release 2 of "Harbor Lights".\nNew: lighthouse.']],
    ["signed out", signedOut],
  ]);
  expect(again.output).not.toMatch(/ERROR|panicked/);
  expect(asked.at(0)).toBe("/oauth/authorize");
  expect(asked.at(-1)).toBe("/oauth/token/revoke");
}, 120_000);
