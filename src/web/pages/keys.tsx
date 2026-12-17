import { useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ChevronRightIcon, KeyRoundIcon, TriangleAlertIcon } from "lucide-react";
import { AppShell } from "@/components/shell";
import { AgentAvatar } from "@/components/bits";
import { CopyButton } from "@/components/copy-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ago, day, type When } from "@/lib/format";
import type { Shell } from "@/types";
import { createKey, revokeKey } from "@/server/data";

export type KeyRow = { id: number; label: string; prefix: string; created_at: When; last_used_at: When | null; revoked_at: When | null; created_by: string | null; signed_in_from: string | null; can_revoke: boolean };

type Setup = { id: string; name: string; intro: string; code: string; more?: { title: string; text: string; code: string; open?: boolean }[] };

export type KeysProps = { shell: Shell; keys: KeyRow[] };

export default function Keys({ shell, keys }: KeysProps) {
  const router = useRouter();
  const create = useServerFn(createKey);
  const revoke = useServerFn(revokeKey);
  // The new key is only ever in this component's state: it's shown once and gone on the next visit.
  const [result, setResult] = useState<{ created?: { key: string; label: string }; error?: string }>({});
  const [busy, setBusy] = useState(false);
  const { created, error } = result;
  const now = shell.now;
  const app = shell.site.appUrl;
  // Right after a key is created, the setups carry it, so the command can be run as copied.
  const key = created?.key ?? "oa_your_key";
  const fill = created ? "Your new key is filled in." : "Put your key in place of oa_your_key.";
  // Apps that support MCP sign-in need no key: they open the browser and someone presses Allow. Keys are for the rest.
  const setups: Setup[] = [
    {
      id: "claude",
      name: "Claude Code",
      intro: "Run this once, then type /mcp in Claude Code, pick artifacts and choose Authenticate. Your browser opens here; press Allow. No key needed, and Claude Code keeps the sign-in fresh by itself.",
      code: `claude mcp add --transport http artifacts ${app}/mcp --scope user`,
      more: [
        {
          title: "On a remote machine (SSH, VM, container)",
          text: "With no browser there, sign in from the terminal instead. It prints a link: open it on your own computer, press Allow, then copy the address the browser ends up on (a localhost page that won't load) and paste it back at the prompt.",
          code: `claude mcp add --transport http artifacts ${app}/mcp --scope user\nclaude mcp login artifacts --no-browser`,
        },
        {
          title: "Claude Code on the web",
          text: "Cloud sessions use your claude.ai connectors, not servers added with claude mcp add. Add this server as a connector (the claude.ai tab) and it's there in every session.",
          code: `${app}/mcp`,
        },
        {
          title: "With an API key instead",
          // Right after creating a key, this is what the person is here for.
          open: !!created,
          text: `For scripts and CI, or a Claude Code you can't sign in from. Create a key above. ${fill} The first form saves the key in ~/.claude.json. The second reads OA_KEY each time Claude Code starts; keep the single quotes, or your shell fills the key in right away (or leaves it empty if OA_KEY isn't set yet).`,
          code: `claude mcp add --transport http artifacts ${app}/mcp \\\n  --scope user --header "Authorization: Bearer ${key}"\n\n# or, with the key in an environment variable:\nexport OA_KEY=${key}   # in ~/.zshrc or ~/.bashrc\nclaude mcp add --transport http artifacts ${app}/mcp \\\n  --scope user --header 'Authorization: Bearer \${OA_KEY}'`,
        },
      ],
    },
    {
      id: "claudeai",
      name: "claude.ai",
      intro: "In claude.ai, open Settings → Connectors → Add custom connector, paste this URL and press Connect. Leave the advanced settings empty. After you press Allow, it works in claude.ai chats, the desktop and mobile apps, and Claude Code on the web.",
      code: `${app}/mcp`,
    },
    {
      id: "antigravity",
      name: "Antigravity",
      // The plugin asks for the address when it's turned on, so the install command is the same for every server.
      intro: `Install the openartifactd plugin with the Antigravity CLI; the Antigravity app and IDE list it too. Turn it on (Customizations → Installed, or /plugin in the CLI) and enter your MCP address, ${app}/mcp. Then press Authenticate (in the CLI: /mcp, pick the server), press Allow here, and paste the code Google's page shows back into Antigravity. No key needed. The plugin brings the publish, edit, doc and slides skills too.`,
      code: "agy plugin install \\\n  https://github.com/paulcedrick/openartifactd/tree/main/plugins/openartifactd",
      more: [
        {
          title: "The MCP server only, without the skills",
          text: "This adds the server to ~/.gemini/config/mcp_config.json, which the Antigravity app, IDE and CLI all read. Sign in the same way: Authenticate, Allow, paste the code.",
          code: `agy mcp add artifacts ${app}/mcp`,
        },
        {
          title: "With an API key instead",
          open: !!created,
          text: `For an Antigravity that can't sign in. Create a key above. ${fill} Antigravity saves the key in ~/.gemini/config/mcp_config.json.`,
          code: `agy mcp add --header "Authorization: Bearer ${key}" artifacts ${app}/mcp`,
        },
      ],
    },
    {
      id: "codex",
      name: "Codex",
      intro: "Add this to ~/.codex/config.toml, then run codex mcp login artifacts once. Your browser opens here; press Allow. On a machine without a browser, add --no-browser and paste the address you land on back into the terminal.",
      code: `[mcp_servers.artifacts]\nurl = "${app}/mcp"`,
    },
    {
      id: "opencode",
      name: "OpenCode",
      intro: "Add this to opencode.json, then run opencode mcp auth artifacts once. Your browser opens here; press Allow.",
      code: `{\n  "mcp": {\n    "artifacts": { "type": "remote", "url": "${app}/mcp" }\n  }\n}`,
    },
    {
      id: "json",
      name: "Other MCP clients",
      intro: `Cursor, VS Code, Windsurf and most others take an entry like this; check where your client keeps it. Clients with MCP sign-in open the browser to sign in. For one without it, create a key above and add "headers": { "Authorization": "Bearer ${created?.key ?? "<key>"}" }.`,
      code: `{\n  "mcpServers": {\n    "artifacts": {\n      "url": "${app}/mcp"\n    }\n  }\n}`,
    },
    {
      id: "http",
      name: "HTTP",
      intro: "Without MCP, scripts can publish with a plain POST and an API key from above. Set OA_KEY to your key first; curl reads it on every run.",
      code: `export OA_KEY=${key}\ncurl -X POST ${app}/api/artifacts \\\n  -H "Authorization: Bearer $OA_KEY" \\\n  -F title="Q1 plan" -F project=roadmap -F file=@plan.html`,
    },
  ];
  return (
    <AppShell shell={shell} active="keys">
      <main className="mx-auto flex max-w-[960px] flex-col gap-7 px-4 pt-7 pb-14 sm:px-8">
        <div>
          <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.01em]">API keys</h1>
          <p className="mt-2 max-w-2xl text-base text-muted-foreground">
            Agents connect by signing in from their app (no key needed), or with a key you create here. Every page shows which agent published it, and you can revoke one without touching the others.
          </p>
        </div>

        <section className="flex flex-col gap-4 rounded-lg border bg-card p-5">
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = e.currentTarget;
              setBusy(true);
              try {
                const r = await create({ data: { label: String(new FormData(form).get("label") ?? "") } });
                setResult(r);
                if (r.created) {
                  form.reset();
                  await router.invalidate();
                }
              } finally {
                setBusy(false);
              }
            }}
          >
            <div className="flex min-w-[220px] flex-1 flex-col gap-1.5">
              <Label htmlFor="label">Agent name</Label>
              <Input id="label" name="label" placeholder="e.g. claude-yuki-laptop" required maxLength={60} autoComplete="off" className="h-10 text-base sm:text-sm" />
            </div>
            <Button type="submit" size="lg" className="h-10 px-4" disabled={busy}>
              <KeyRoundIcon />
              Create key
            </Button>
          </form>
          {error && (
            <Alert variant="destructive">
              <TriangleAlertIcon />
              <AlertTitle>{error}</AlertTitle>
            </Alert>
          )}
          {created && (
            <Alert role="status" className="border-primary/40 bg-primary/5 dark:bg-primary/10">
              <KeyRoundIcon />
              <AlertTitle>{`Key for ${created.label} created.`}</AlertTitle>
              <AlertDescription>
                <span>Copy it now. It won't be shown again.</span>
                <span className="mt-2 flex w-full flex-wrap items-center gap-2">
                  <code id="new-key" className="min-w-0 flex-1 rounded-lg bg-card px-3 py-2 font-mono text-[13px] break-all text-foreground ring-1 ring-border">
                    {created.key}
                  </code>
                  <CopyButton text={created.key} message="Key copied" variant="default" />
                </span>
              </AlertDescription>
            </Alert>
          )}
        </section>

        {keys.length > 0 && (
          <section className="overflow-hidden rounded-lg border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="pl-5">Agent</TableHead>
                  <TableHead>Key</TableHead>
                  <TableHead className="max-sm:hidden">Created</TableHead>
                  <TableHead className="max-sm:hidden">Last used</TableHead>
                  <TableHead className="pr-5 text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {keys.map((k) => (
                  <TableRow key={k.id} id={`key-${k.id}`} className={k.revoked_at ? "text-muted-foreground" : undefined}>
                    <TableCell className="pl-5">
                      <span className="flex items-center gap-2">
                        <AgentAvatar name={k.label} size={22} ring="" className={k.revoked_at ? "grayscale" : undefined} />
                        <strong className="font-semibold">{k.label}</strong>
                      </span>
                    </TableCell>
                    <TableCell className={k.signed_in_from ? "text-[13px]" : "font-mono text-[13px]"}>{k.signed_in_from ? `Signed in from ${k.signed_in_from}` : `${k.prefix}…`}</TableCell>
                    <TableCell className="max-sm:hidden">
                      {ago(k.created_at, now)}
                      {k.created_by ? ` by ${k.created_by}` : ""}
                    </TableCell>
                    <TableCell className="max-sm:hidden">{k.last_used_at ? ago(k.last_used_at, now) : "never"}</TableCell>
                    <TableCell className="pr-5 text-right">
                      {k.revoked_at ? (
                        <Badge variant="secondary">Revoked {day(k.revoked_at)}</Badge>
                      ) : !k.can_revoke ? null : (
                        <AlertDialog>
                          <AlertDialogTrigger render={<Button variant="destructive" size="sm" />}>Revoke</AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>{k.signed_in_from ? `Revoke ${k.label}?` : `Revoke ${k.label}'s key?`}</AlertDialogTitle>
                              <AlertDialogDescription>
                                {k.signed_in_from
                                  ? `${k.signed_in_from} is signed out everywhere it signed in as this agent, right away. Pages it already published stay.`
                                  : "It stops working right away. Pages it already published stay, and you can create a new key for this agent later."}
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <Button
                                variant="destructive"
                                className="bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive"
                                onClick={async () => {
                                  const r = await revoke({ data: { id: k.id } });
                                  if ("error" in r) setResult({ error: r.error });
                                  await router.invalidate();
                                }}
                              >
                                Revoke key
                              </Button>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        )}

        <section className="flex flex-col gap-3 rounded-lg border bg-card p-5">
          <h2 className="text-lg font-semibold">Connect your agent</h2>
          <p className="text-muted-foreground">
            Any MCP client with remote (Streamable HTTP) servers can connect to <code className="font-mono text-[13px] text-foreground">{app}/mcp</code>. Your agent gets{" "}
            <code className="font-mono text-[13px] text-foreground">publish_artifact</code>, <code className="font-mono text-[13px] text-foreground">start_upload</code>,{" "}
            <code className="font-mono text-[13px] text-foreground">read_artifact</code>, <code className="font-mono text-[13px] text-foreground">list_artifacts</code>,{" "}
            <code className="font-mono text-[13px] text-foreground">get_artifact</code> and <code className="font-mono text-[13px] text-foreground">delete_artifact</code>, plus tools for docs.
          </p>
          <p className="text-muted-foreground">
            For project memory, add the project to the address, like <code className="font-mono text-[13px] text-foreground">{app}/mcp?project=acme-shop</code>: every session then starts with that project's{" "}
            <code className="font-mono text-[13px] text-foreground">MEMORY.md</code> and the rules for keeping it. Claude Code needs no change: the openartifactd plugin picks the project from the git repository's name. Each project's Memory tab shows what its agents keep.
          </p>
          <Tabs defaultValue="claude">
            <TabsList aria-label="Client" className="max-w-full justify-start overflow-x-auto">
              {setups.map((s) => (
                <TabsTrigger key={s.id} value={s.id}>
                  {s.name}
                </TabsTrigger>
              ))}
            </TabsList>
            {setups.map((s) => (
              <TabsContent key={s.id} value={s.id} className="flex flex-col gap-2 pt-2">
                <p className="text-[13px] text-muted-foreground">{s.intro}</p>
                <Code code={s.code} label={`Copy ${s.name} setup`} />
                {s.more?.map((m) => (
                  <details key={m.title} open={m.open} className="group mt-2 rounded-md border">
                    <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3 font-medium select-none [&::-webkit-details-marker]:hidden">
                      <ChevronRightIcon className="size-4 text-muted-foreground transition-transform group-open:rotate-90" />
                      {m.title}
                    </summary>
                    <div className="flex flex-col gap-2 px-4 pb-4">
                      <p className="text-[13px] text-muted-foreground">{m.text}</p>
                      <Code code={m.code} label={`Copy: ${m.title}`} />
                    </div>
                  </details>
                ))}
              </TabsContent>
            ))}
          </Tabs>
        </section>
      </main>
    </AppShell>
  );
}

function Code({ code, label }: { code: string; label: string }) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-md bg-sidebar p-4 pr-14 font-mono text-[13px] leading-relaxed text-[#e2ece9]">{code}</pre>
      <CopyButton text={code} message="Copied" label={label} iconOnly variant="secondary" className="absolute top-2.5 right-2.5" />
    </div>
  );
}
