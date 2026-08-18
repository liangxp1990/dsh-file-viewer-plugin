/** Wire shape shared by the Node endpoint and the browser plugin. */
export interface FileViewerWireConfig {
  runtimeUrl: string
  assetBaseUrl: string
}

/** Side-panel target rendered by the browser half. */
export interface FileViewerTarget {
  sessionId: string
  path: string
  url: string
  filename: string
}
