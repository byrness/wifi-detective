import path from "node:path";
import { startServer } from "./app.ts";
import { savedKey } from "./access-key.ts";
import { DatabaseTooNewError } from "./db.ts";

// Browser mode: run from source and open the dashboard with the link it prints
const port = Number(process.env.PORT ?? 4545);
const root = path.resolve(import.meta.dirname, "..");

const dataDir = process.env.WIFI_DETECTIVE_DATA ?? path.join(root, "data");

try {
  const accessKey = savedKey(dataDir);
  const server = await startServer({
    port,
    dataDir,
    accessKey,
    distDir: path.join(root, "dist"),
  });
  console.log(`\n  🔍 Wi-Fi Detective is running. Open it with this link, which lets your browser in:\n\n  ${process.env.DASHBOARD_URL ?? server.url}/api/open?key=${accessKey}\n`);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      server.close();
      process.exit(0);
    });
  }
} catch (e) {
  const portTaken = (e as NodeJS.ErrnoException).code === "EADDRINUSE";
  if (!portTaken && !(e instanceof DatabaseTooNewError)) throw e;
  console.error(`\n  ${portTaken ? `Port ${port} is already in use. Is Wi-Fi Detective already running?` : (e as Error).message}\n`);
  process.exit(1);
}
