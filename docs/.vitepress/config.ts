import { defineConfig } from "vitepress";

export default defineConfig({
  title: "Flare Control Docs",
  description:
    "Documentation for the Cloudflare-native agent orchestration platform",
  cleanUrls: true,
  lastUpdated: true,
  head: [["meta", { name: "theme-color", content: "#0f766e" }]],
  themeConfig: {
    siteTitle: "Flare Control - Agentic Platform",
    nav: [
      { text: "Get Started", link: "/getting-started" },
      { text: "Architecture", link: "/architecture" },
      { text: "Supabase", link: "/supabase" },
      { text: "API Reference", link: "/api-reference" },
      { text: "SMS", link: "/sms" },
      { text: "Cloudflare Resources", link: "/cloudflare-resources" },
    ],
    sidebar: {
      "/": [
        {
          text: "Overview",
          items: [
            { text: "Home", link: "/" },
            { text: "Getting Started", link: "/getting-started" },
          ],
        },
        {
          text: "Reference",
          items: [
            { text: "Architecture", link: "/architecture" },
            { text: "Supabase", link: "/supabase" },
            { text: "API Reference", link: "/api-reference" },
            { text: "Cloudflare Resources", link: "/cloudflare-resources" },
          ],
        },
        {
          text: "Operations",
          items: [
            { text: "Telegram", link: "/telegram" },
            { text: "SMS", link: "/sms" },
            { text: "Troubleshooting", link: "/troubleshooting" },
          ],
        },
      ],
    },
    outlineTitle: "On this page",
    socialLinks: [],
    footer: {
      message: "Cloudflare-native agent orchestration platform",
      copyright:
        "Documentation reflects the current shipped state of the repo.",
    },
  },
});
