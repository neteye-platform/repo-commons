// Minimal GitHub REST client on the Node built-ins: it also runs in the
// Renovate container, which has no node_modules of this package.
export function client({ token, repository, apiUrl = "https://api.github.com" }) {
  async function request(method, path, body, { allow404 = false } = {}) {
    const url = path.startsWith("https://") ? path : `${apiUrl}/repos/${repository}${path}`;
    const response = await fetch(url, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (allow404 && response.status === 404) {
      return { data: undefined, headers: response.headers };
    }
    if (!response.ok) {
      throw new Error(`${method} ${url}: ${response.status} ${await response.text()}`);
    }
    return { data: response.status === 204 ? undefined : await response.json(), headers: response.headers };
  }

  async function paginate(path) {
    const items = [];
    let next = `${path}${path.includes("?") ? "&" : "?"}per_page=100`;
    while (next) {
      const { data, headers } = await request("GET", next);
      items.push(...data);
      next = /<([^>]+)>;\s*rel="next"/.exec(headers.get("link") ?? "")?.[1];
    }
    return items;
  }

  return { request, paginate };
}
