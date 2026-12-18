/**
 * 浏览器预览入口：把真实 WorkbenchView 暴露给 harness 页面。
 * 仅用于 scripts/preview-workbench.mjs，不进插件产物。
 */
import { WorkbenchView } from "../../src/views/workbenchView";

declare global {
  interface Window {
    OWB_PREVIEW?: { WorkbenchView: typeof WorkbenchView };
  }
}

window.OWB_PREVIEW = { WorkbenchView };
