import React from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import "./styles.css";

/** 兜底：任何渲染异常都不让界面变成黑屏，给出可操作的自救按钮 */
class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null; info: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null, info: "" };
  }

  static getDerivedStateFromError(error: Error) {
    return { error, info: "" };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    const text = `${new Date().toISOString()}\n${error.stack ?? error.message}\n${info.componentStack ?? ""}`;
    this.setState({ error, info: text });
    try {
      console.error(text);
    } catch {
      /* 忽略 */
    }
    // 落盘，方便用户把文件发过来
    try {
      void invoke("log_ui_crash", { text });
    } catch {
      /* 忽略 */
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 24,
            fontFamily: "system-ui, sans-serif",
            color: "#e6edf3",
            background: "#0b0f14",
            height: "100%",
            overflow: "auto",
          }}
        >
          <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>界面出错了 / UI crashed</h2>
          <p style={{ margin: "0 0 12px", fontSize: 13, color: "#94a3b8" }}>{this.state.error.message}</p>
          <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            <button
              onClick={() => window.location.reload()}
              style={{
                padding: "8px 14px",
                borderRadius: 8,
                border: "1px solid #334155",
                background: "#1e293b",
                color: "#e2e8f0",
                cursor: "pointer",
              }}
            >
              重新加载 / Reload
            </button>
            <button
              onClick={() => {
                try {
                  localStorage.removeItem("theme");
                  localStorage.removeItem("lang");
                } catch {
                  /* 忽略 */
                }
                window.location.reload();
              }}
              style={{
                padding: "8px 14px",
                borderRadius: 8,
                border: "1px solid #334155",
                background: "#1e293b",
                color: "#e2e8f0",
                cursor: "pointer",
              }}
            >
              重置界面状态 / Reset UI
            </button>
          </div>
          <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-all", fontSize: 11, color: "#94a3b8" }}>
            {this.state.info}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
