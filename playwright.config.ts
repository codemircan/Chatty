import {defineConfig} from "@playwright/test";
export default defineConfig({
 testDir:"tests", workers:1,
 use:{channel:"msedge",baseURL:"http://127.0.0.1:4183",viewport:{width:800,height:600}},
 webServer:{command:"pnpm exec vite preview --host 127.0.0.1 --port 4183 --strictPort",url:"http://127.0.0.1:4183"}
});
