import { defineConfig } from "vitest/config";
import path from "node:path";

// 判分跑在根 workspace：react/react-dom 强制解析到根 node_modules 单例，
// 否则 web/node_modules 的第二份 React 会让 UI 用例假红（Invalid hook call）。
export default defineConfig({
  resolve: {
    alias: {
      react: path.resolve(__dirname, "node_modules/react"),
      "react-dom": path.resolve(__dirname, "node_modules/react-dom")
    }
  },
  test: {
    include: ["verifier/*.test.ts"],
    globalSetup: ["verifier/global-setup.mts"],
    // 五个测试文件共用同一个 crmkit 库与同一对进程（被测服务 + mock-erp）：
    // 必须串行；每个用例开头 resetAll() 复位两边状态。
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 120000
  }
});
