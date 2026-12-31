export const githubProxyOptions = [
  { value: "gh-proxy.com", label: "gh-proxy.com" },
  { value: "gh-proxy.org", label: "gh-proxy.org" },
  { value: "off", label: "关闭" },
] as const;

export type GithubProxy = typeof githubProxyOptions[number]["value"];

export function normalizeGithubProxy(value: string): GithubProxy {
  return githubProxyOptions.find((option) => option.value === value)?.value ?? "gh-proxy.com";
}
