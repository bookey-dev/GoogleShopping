import { ProxyAgent, setGlobalDispatcher } from "undici";

function proxyFromEnv() {
  return (
    process.env.GOOGLE_PROXY_URL ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy ||
    null
  );
}

function maskProxyUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.username) url.username = "***";
    if (url.password) url.password = "***";
    return url.toString();
  } catch {
    return value.replace(/\/\/.*@/, "//***:***@");
  }
}

const proxyUrl = proxyFromEnv();
const maskedProxyUrl = proxyUrl ? maskProxyUrl(proxyUrl) : null;

if (proxyUrl) {
  setGlobalDispatcher(new ProxyAgent(proxyUrl));
  console.log(`HTTP proxy enabled for outbound requests: ${maskedProxyUrl}`);
}

export function getProxyInfo() {
  return {
    enabled: Boolean(proxyUrl),
    url: maskedProxyUrl
  };
}

export function getProxyUrl() {
  return proxyUrl;
}
