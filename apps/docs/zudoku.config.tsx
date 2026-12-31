import type { ZudokuConfig } from "zudoku";

const config: ZudokuConfig = {
  site: {
    title: "Jackline Docs",
    showPoweredBy: false,
    logo: {
      src: { light: "/logo-light.svg", dark: "/logo-dark.svg" },
      alt: "Jackline",
      width: "168px",
    },
  },
  metadata: {
    title: "Jackline Docs",
    description:
      "Self-hostable MCP policy gateway — setup guides and Admin API reference generated from OpenAPI.",
  },
  navigation: [
    {
      type: "category",
      label: "Guides",
      items: [
        "/introduction",
        "/self-hosting",
        "/connect-cursor",
        "/protocol-support",
        "/harness-reauth",
        "/mcp-approvals",
        "/google-api-servers",
        "/authentication",
        "/mcp-oauth",
        "/shared-oauth-apps",
        "/multiple-accounts",
        "/a2a-agents",
      ],
    },
    {
      type: "link",
      to: "/api",
      label: "API Reference",
    },
  ],
  redirects: [{ from: "/", to: "/introduction" }],
  apis: [
    {
      type: "file",
      input: "./apis/openapi.json",
      path: "/api",
    },
  ],
  docs: {
    files: "/pages/**/*.{md,mdx}",
  },
  defaults: {
    apis: {
      examplesLanguage: "shell",
      schemaDownload: {
        enabled: true,
        fileName: "jackline-openapi",
      },
    },
  },
};

export default config;
