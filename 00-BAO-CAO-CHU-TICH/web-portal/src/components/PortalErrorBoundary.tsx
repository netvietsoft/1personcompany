"use client";

import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface State {
  hasError: boolean;
  errorMessage: string;
}

export default class PortalErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error?.message || "Lỗi hiển thị phía trình duyệt.",
    };
  }

  componentDidCatch(error: Error) {
    const msg = String(error?.message || "");
    const isChunkErr =
      msg.includes("ChunkLoadError") ||
      msg.includes("Loading chunk") ||
      msg.includes("Failed to fetch dynamically imported module");
    if (isChunkErr && typeof window !== "undefined") {
      const key = "nextai_chunk_reload_once";
      if (!sessionStorage.getItem(key)) {
        sessionStorage.setItem(key, "1");
        window.location.reload();
      }
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          padding: 20,
          background: "#f5f5f7",
        }}
      >
        <div
          className="card"
          style={{ maxWidth: 480, width: "100%", textAlign: "left" }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <AlertTriangle size={22} color="#d93025" />
            <h2 style={{ margin: 0 }}>Phiên bản giao diện vừa được cập nhật</h2>
          </div>
          <p className="muted" style={{ marginBottom: 12 }}>
            Trình duyệt đang giữ tệp bộ nhớ đệm cũ hoặc gặp ngoại lệ tạm thời: <code>{this.state.errorMessage}</code>
          </p>
          <div className="btn-row">
            <button
              className="btn btn-primary"
              onClick={() => {
                if (typeof window !== "undefined") {
                  sessionStorage.removeItem("nextai_chunk_reload_once");
                  window.location.reload();
                }
              }}
            >
              <RefreshCw size={15} /> Tải lại bản mới nhất
            </button>
          </div>
        </div>
      </div>
    );
  }
}
