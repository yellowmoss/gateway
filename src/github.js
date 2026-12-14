const GH_API = 'https://api.github.com';

function ghHeaders(env) {
  return {
    Authorization: `Bearer ${env.GITHUB_PAT}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'yellowmoss-gateway',
  };
}

function encodePath(path) {
  return path
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function decodeBase64Utf8(b64) {
  const bin = atob(String(b64 || '').replace(/\n/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function encodeUtf8Base64(text) {
  const bytes = new TextEncoder().encode(String(text));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function repoNames(env) {
  const fallbackRepo = env.STORE_REPO || env.DATA_REPO || env.CONFIG_REPO || 'webstore';
  return {
    owner: env.GITHUB_OWNER || 'yellowmoss',
    storeRepo: fallbackRepo,
  };
}

export async function ghGetFile(env, repo, path) {
  const { owner } = repoNames(env);
  const res = await fetch(`${GH_API}/repos/${owner}/${repo}/contents/${encodePath(path)}`, {
    headers: ghHeaders(env),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub GET ${repo}/${path}: ${res.status}`);
  const data = await res.json();
  return {
    content: decodeBase64Utf8(data.content),
    sha: data.sha,
  };
}

export async function ghPutFile(env, repo, path, content, message, sha = null) {
  const { owner } = repoNames(env);
  const body = { message, content: encodeUtf8Base64(content) };
  if (sha) body.sha = sha;

  const res = await fetch(`${GH_API}/repos/${owner}/${repo}/contents/${encodePath(path)}`, {
    method: 'PUT',
    headers: { ...ghHeaders(env), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`GitHub PUT ${repo}/${path}: ${res.status}`);
  return res.json();
}

export async function ghDeleteFile(env, repo, path, sha, message) {
  const { owner } = repoNames(env);
  const res = await fetch(`${GH_API}/repos/${owner}/${repo}/contents/${encodePath(path)}`, {
    method: 'DELETE',
    headers: { ...ghHeaders(env), 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, sha }),
  });
  if (!res.ok) throw new Error(`GitHub DELETE ${repo}/${path}: ${res.status}`);
}

export async function ghListDir(env, repo, path = '') {
  const { owner } = repoNames(env);
  const suffix = path ? `/${encodePath(path)}` : '';
  const res = await fetch(`${GH_API}/repos/${owner}/${repo}/contents${suffix}`, {
    headers: ghHeaders(env),
  });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error(`GitHub LIST ${repo}/${path}: ${res.status}`);
  const items = await res.json();
  return Array.isArray(items) ? items : [];
}
