import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const url = new URL(process.argv[2]);
if (url.href !== url.origin + "/" || (url.protocol !== "https:" &&
    !(url.protocol === "http:" && url.hostname === "localhost"))) {
  throw Error("请输入 HTTPS 服务源地址，本地开发可使用 http://localhost:8787。");
}
const root = new URL("../", import.meta.url);
const target = process.argv[3] ? pathToFileURL(resolve(process.argv[3]) + "/") : new URL("dist/GmailChecker/", root);
await mkdir(target, { recursive: true });
await cp(new URL("extension-web/", root), target, { recursive: true });
await copyFile(new URL("LICENSE", root), new URL("LICENSE", target));
const manifestFile = new URL("manifest.json", target);
const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
const match = url.protocol + "//" + url.hostname + "/*";
manifest.host_permissions = manifest.host_permissions.filter(host => host !== "http://localhost/*");
manifest.host_permissions.push(match);
manifest.externally_connectable = { matches: [match] };
manifest.content_security_policy.extension_pages =
  manifest.content_security_policy.extension_pages.replace("http://localhost:8787", url.origin);
await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
await writeFile(new URL("service-origin.js", target),
  "export const serviceOrigin = " + JSON.stringify(url.origin) + ";\n");
console.log(target.pathname);
