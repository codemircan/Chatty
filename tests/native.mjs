import { preview } from "vite";
import { spawn } from "node:child_process";
const server = await preview({
  preview: { host: "127.0.0.1", port: 1420, strictPort: true },
});
try {
  const child = spawn(
    "cargo",
    [
      "test",
      "--locked",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "--lib",
      "native_popout",
      "--",
      "--ignored",
      "--nocapture",
    ],
    { stdio: "inherit", windowsHide: true },
  );
  process.exitCode = await new Promise((resolve) =>
    child.once("exit", resolve),
  );
} finally {
  await server.close();
}
