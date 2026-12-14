import {
  checkLoginThrottle,
  clearFailedLogins,
  clearSessionCookie,
  createSession,
  getExpectedPassphrase,
  normalizePassphrase,
  recordFailedLogin,
  revokeSession,
  rotateSession,
  verifySession,
} from './auth.js';
import { ghDeleteFile, ghGetFile, ghListDir, ghPutFile, repoNames } from './github.js';
import {
  htmlResponse,
  renderAuthorsPage,
  renderExplorerPage,
  renderFolderEditorPage,
  renderLocationsPage,
  renderLoginPage,
  renderTopicsPage,
  renderUploadPage,
} from './render.js';
import { getFormState, getWebhookStatus, saveFormState, saveWebhookStatus } from './store.js';

const JSONLD_CONTEXT = {
  id: '@id',
  type: '@type',
  username: 'https://schema.org/identifier',
  nameEn: 'https://schema.org/name',
  nameLocal: 'https://schema.org/alternateName',
  lat: 'https://schema.org/latitude',
  lon: 'https://schema.org/longitude',
  wikidataId: 'https://www.wikidata.org/prop/direct/P18',
  plusCode: 'https://schema.org/geo',
  parent: { '@id': 'https://example.org/ns#parent', '@type': '@id' },
  edges: { '@id': 'https://example.org/ns#connectedTo', '@type': '@id', '@container': '@set' },
  documents: { '@id': 'https://example.org/ns#documents', '@type': '@id', '@container': '@set' },
  connectorOnly: 'https://example.org/ns#connectorOnly',
};

function randomThreeLetterCode() {
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  let out = '';
  for (let i = 0; i < 3; i++) {
    out += letters[Math.floor(Math.random() * letters.length)];
  }
  return out;
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function parseYamlMap(text) {
  const map = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim().replace(/^"(.*)"$/, '$1');
  }
  return map;
}

function serializeYaml(fields) {
  const safeTitle = String(fields.title || '').replaceAll('"', '\\"');
  return (
    [
      `location: ${fields.location || ''}`,
      `draft: ${fields.draft ? 'true' : 'false'}`,
      `author: ${fields.author || ''}`,
      `topics: ${(fields.topics || []).join(', ')}`,
      `title: "${safeTitle}"`,
      `date: ${fields.date || '2026-12-14'}`,
    ].join('\n') + '\n'
  );
}

async function loadJsonLdDoc(env, repo, path, fallbackDoc) {
  const file = await ghGetFile(env, repo, path);
  if (!file) return { doc: fallbackDoc, sha: null };
  const parsed = JSON.parse(file.content);
  return {
    doc: { '@context': JSONLD_CONTEXT, ...fallbackDoc, ...parsed },
    sha: file.sha,
  };
}

async function authorHasDocuments(env, repo, username) {
  const items = await ghListDir(env, repo, '');
  const folders = items.filter((i) => i.type === 'dir' && /^[a-zA-Z0-9]{3}$/.test(i.name));
  for (const folder of folders) {
    const yf = await ghGetFile(env, repo, `${folder.name}/companion.yaml`);
    if (!yf) continue;
    const map = parseYamlMap(yf.content);
    if (String(map.author || '').trim() === username) {
      return folder.name;
    }
  }
  return null;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;
    const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
    const { owner, storeRepo } = repoNames(env);

    // Webhook from GitHub Action -> stores result in KV without writing back to GitHub
    if (path === '/webhook/github' && req.method === 'POST') {
      const provided = req.headers.get('X-Webhook-Secret') || '';
      if (!env.WEBHOOK_SECRET || provided !== env.WEBHOOK_SECRET) {
        return new Response('Unauthorized', { status: 401 });
      }
      const payload = await req.json();
      const folder = String(payload.folder || '');
      if (!/^[a-zA-Z0-9]{3}$/.test(folder)) {
        return new Response('Invalid folder', { status: 400 });
      }
      const statusFile = await ghGetFile(env, storeRepo, `${folder}/status.json`);
      const parsedStatus = statusFile ? JSON.parse(statusFile.content) : {};
      const yamlFile = payload.valid ? await ghGetFile(env, storeRepo, `${folder}/companion.yaml`) : null;

      await saveWebhookStatus(env, folder, {
        valid: Boolean(payload.valid),
        hasFatalError: Boolean(parsedStatus.has_fatal_error),
        errors: Array.isArray(parsedStatus.errors) ? parsedStatus.errors : [],
        companionYaml: yamlFile ? yamlFile.content : '',
      });
      return new Response('OK', { status: 200 });
    }

    if (path === '/login' && req.method === 'POST') {
      const throttle = await checkLoginThrottle(env, ip);
      if (throttle.blocked) {
        return renderLoginPage('Too many failed attempts. Try again later.');
      }
      const form = await req.formData();
      const submitted = normalizePassphrase(form.get('passphrase'));
      const expected = getExpectedPassphrase(env);
      if (!expected || submitted !== expected) {
        await recordFailedLogin(env, ip, throttle.count);
        return renderLoginPage('Incorrect passphrase.');
      }
      await clearFailedLogins(env, ip);
      const { cookieHeader } = await createSession(env);
      return new Response(null, {
        status: 302,
        headers: { Location: '/', 'Set-Cookie': cookieHeader },
      });
    }

    const session = await verifySession(req, env);

    if (path === '/session/rotate' && req.method === 'POST') {
      if (!session) return new Response(null, { status: 302, headers: { Location: '/' } });
      const { cookieHeader } = await rotateSession(env, session.sessionId);
      return new Response(null, {
        status: 302,
        headers: { Location: '/', 'Set-Cookie': cookieHeader },
      });
    }

    if (path === '/logout' && req.method === 'POST') {
      if (session) await revokeSession(env, session.sessionId);
      return new Response(null, {
        status: 302,
        headers: { Location: '/', 'Set-Cookie': clearSessionCookie() },
      });
    }

    if (!session) {
      return renderLoginPage('');
    }

    // Explorer: 3-letter folder + title, sorted by date, paginated
    if (path === '/' && req.method === 'GET') {
      const page = Math.max(1, Number(url.searchParams.get('page') || '1') || 1);
      const pageSize = 10;
      const items = await ghListDir(env, storeRepo, '');
      const folders = items.filter((i) => i.type === 'dir' && /^[a-zA-Z0-9]{3}$/.test(i.name));

      const rows = await Promise.all(
        folders.map(async (f) => {
          const yf = await ghGetFile(env, storeRepo, `${f.name}/companion.yaml`);
          const map = yf ? parseYamlMap(yf.content) : {};
          return { code: f.name, title: map.title || '(untitled)', date: map.date || '1970-01-01' };
        })
      );

      rows.sort((a, b) => b.date.localeCompare(a.date));
      const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
      const safePage = Math.min(page, totalPages);
      return renderExplorerPage(rows.slice((safePage - 1) * pageSize, safePage * pageSize), safePage, totalPages);
    }

    // Upload .odt or .docx to a new 3-letter folder in storeRepo
    if (path === '/upload' && req.method === 'GET') {
      return renderUploadPage();
    }

    if (path === '/upload' && req.method === 'POST') {
      const form = await req.formData();
      const file = form.get('document');
      if (!file || typeof file.arrayBuffer !== 'function') {
        return renderUploadPage('Please select an .odt or .docx file.');
      }
      const lowerName = String(file.name || '').toLowerCase();
      if (!lowerName.endsWith('.odt') && !lowerName.endsWith('.docx')) {
        return renderUploadPage('Only .odt and .docx files are accepted.');
      }
      const code = randomThreeLetterCode();
      const ext = lowerName.endsWith('.docx') ? 'docx' : 'odt';
      const bytes = new Uint8Array(await file.arrayBuffer());
      const res = await fetch(
        `https://api.github.com/repos/${owner}/${storeRepo}/contents/${code}/source.${ext}`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${env.GITHUB_PAT}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'User-Agent': 'yellowmoss-gateway',
          },
          body: JSON.stringify({
            message: `Upload ${code}/source.${ext}`,
            content: bytesToBase64(bytes),
          }),
        }
      );
      if (!res.ok) {
        return renderUploadPage(`Upload to GitHub failed (${res.status}).`);
      }
      return new Response(null, { status: 302, headers: { Location: `/folder/${code}` } });
    }

    // Authors JSON-LD list
    if (path === '/config/authors' && req.method === 'GET') {
      const { doc } = await loadJsonLdDoc(env, storeRepo, 'authors.jsonld', { authors: [] });
      return renderAuthorsPage({ authors: doc.authors || [] });
    }

    if (path === '/config/authors' && req.method === 'POST') {
      const form = await req.formData();
      const action = String(form.get('action') || 'add');
      const username = String(form.get('username') || '').trim();
      const { doc, sha } = await loadJsonLdDoc(env, storeRepo, 'authors.jsonld', { authors: [] });
      const authors = Array.isArray(doc.authors) ? doc.authors : [];

      if (action === 'add') {
        if (!username) {
          return renderAuthorsPage({ authors, errorMessage: 'Username is required.' });
        }
        if (authors.some((a) => String(a.username).toLowerCase() === username.toLowerCase())) {
          return renderAuthorsPage({ authors, errorMessage: `Username "${username}" already exists.` });
        }
        const slug = encodeURIComponent(username.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'));
        authors.push({ id: `https://example.org/author/${slug}`, type: 'Person', username });
        await ghPutFile(
          env,
          storeRepo,
          'authors.jsonld',
          JSON.stringify({ '@context': JSONLD_CONTEXT, authors }, null, 2),
          `Add author ${username}`,
          sha
        );
        return renderAuthorsPage({ authors, noticeMessage: `Added author "${username}".` });
      }

      if (action === 'delete') {
        const blockingFolder = await authorHasDocuments(env, storeRepo, username);
        if (blockingFolder) {
          return renderAuthorsPage({
            authors,
            errorMessage: `Cannot delete author "${username}": still referenced by document folder "${blockingFolder}". Delete those documents first.`,
          });
        }
        const nextAuthors = authors.filter((a) => a.username !== username);
        await ghPutFile(
          env,
          storeRepo,
          'authors.jsonld',
          JSON.stringify({ '@context': JSONLD_CONTEXT, authors: nextAuthors }, null, 2),
          `Delete author ${username}`,
          sha
        );
        return renderAuthorsPage({ authors: nextAuthors, noticeMessage: `Deleted author "${username}".` });
      }
    }

    // Locations JSON-LD tree split by country
    if (path === '/config/locations' && req.method === 'GET') {
      const country =
        (url.searchParams.get('country') || 'gb').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'gb';
      const query = String(url.searchParams.get('q') || '').trim();
      const { doc } = await loadJsonLdDoc(env, storeRepo, `locations-${country}.jsonld`, { locations: [] });
      return renderLocationsPage({ country, query, locations: doc.locations || [] });
    }

    if (path === '/config/locations' && req.method === 'POST') {
      const form = await req.formData();
      const country =
        String(form.get('country') || 'gb').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'gb';
      const id = String(form.get('id') || '').trim();
      const nameEn = String(form.get('nameEn') || '').trim();
      const nameLocal = String(form.get('nameLocal') || '').trim();
      const lat = Number(form.get('lat'));
      const lon = Number(form.get('lon'));
      const wikidataId = String(form.get('wikidataId') || '').trim();
      const plusCode = String(form.get('plusCode') || '').trim();
      const parent = String(form.get('parent') || '').trim() || 'world';

      const filePath = `locations-${country}.jsonld`;
      const { doc, sha } = await loadJsonLdDoc(env, storeRepo, filePath, { locations: [] });
      const locations = Array.isArray(doc.locations) ? doc.locations : [];

      if (!id || !nameEn || Number.isNaN(lat) || Number.isNaN(lon)) {
        return renderLocationsPage({
          country,
          query: '',
          locations,
          errorMessage: 'URI, English name, valid latitude, and valid longitude are required.',
        });
      }
      if (locations.some((l) => l.id === id)) {
        return renderLocationsPage({
          country,
          query: '',
          locations,
          errorMessage: `Location URI "${id}" already exists in ${filePath}.`,
        });
      }

      const entry = { id, type: 'Place', nameEn, nameLocal: nameLocal || nameEn, lat, lon, parent };
      if (wikidataId) entry.wikidataId = wikidataId;
      if (plusCode) entry.plusCode = plusCode;

      locations.push(entry);
      await ghPutFile(
        env,
        storeRepo,
        filePath,
        JSON.stringify({ '@context': JSONLD_CONTEXT, locations }, null, 2),
        `Add location ${nameEn} (${country})`,
        sha
      );
      return renderLocationsPage({ country, query: '', locations, noticeMessage: `Added location "${nameEn}".` });
    }

    // Topics JSON-LD bi-directed graph
    if (path === '/config/topics' && req.method === 'GET') {
      const { doc } = await loadJsonLdDoc(env, storeRepo, 'topics.jsonld', { topics: [] });
      return renderTopicsPage({ topics: doc.topics || [] });
    }

    if (path === '/config/topics' && req.method === 'POST') {
      const form = await req.formData();
      const action = String(form.get('action') || 'add_topic');
      const { doc, sha } = await loadJsonLdDoc(env, storeRepo, 'topics.jsonld', { topics: [] });
      const topics = Array.isArray(doc.topics) ? doc.topics : [];

      if (action === 'add_topic') {
        const id = String(form.get('id') || '').trim();
        const nameEn = String(form.get('nameEn') || '').trim();
        const connectorOnly = form.get('connectorOnly') === '1';

        if (!id || !nameEn) {
          return renderTopicsPage({ topics, errorMessage: 'Topic URI and English label are required.' });
        }
        if (topics.some((t) => t.id === id)) {
          return renderTopicsPage({ topics, errorMessage: `Topic URI "${id}" already exists.` });
        }

        topics.push({ id, type: 'DefinedTerm', nameEn, connectorOnly, edges: [], documents: [] });
        await ghPutFile(
          env,
          storeRepo,
          'topics.jsonld',
          JSON.stringify({ '@context': JSONLD_CONTEXT, topics }, null, 2),
          `Add topic ${nameEn}`,
          sha
        );
        return renderTopicsPage({ topics, noticeMessage: `Added topic "${nameEn}".` });
      }

      if (action === 'link_topics') {
        const uriA = String(form.get('uriA') || '').trim();
        const uriB = String(form.get('uriB') || '').trim();
        if (!uriA || !uriB || uriA === uriB) {
          return renderTopicsPage({ topics, errorMessage: 'Select two distinct topics to link.' });
        }
        for (const t of topics) {
          t.edges = Array.isArray(t.edges) ? t.edges : [];
          if (t.id === uriA && !t.edges.includes(uriB)) t.edges.push(uriB);
          if (t.id === uriB && !t.edges.includes(uriA)) t.edges.push(uriA);
        }
        await ghPutFile(
          env,
          storeRepo,
          'topics.jsonld',
          JSON.stringify({ '@context': JSONLD_CONTEXT, topics }, null, 2),
          `Link topics ${uriA} <-> ${uriB}`,
          sha
        );
        return renderTopicsPage({ topics, noticeMessage: 'Linked topics bi-directionally.' });
      }
    }

    // Folder editor (no images rendered; errors in bold red)
    const folderMatch = path.match(/^\/folder\/([a-zA-Z0-9]{3})$/);
    if (folderMatch && req.method === 'GET') {
      const code = folderMatch[1];
      const [yamlFile, authorsDoc, locDoc, topicsDoc, savedState, webhookState] = await Promise.all([
        ghGetFile(env, storeRepo, `${code}/companion.yaml`),
        loadJsonLdDoc(env, storeRepo, 'authors.jsonld', { authors: [] }),
        loadJsonLdDoc(env, storeRepo, 'locations-gb.jsonld', { locations: [] }),
        loadJsonLdDoc(env, storeRepo, 'topics.jsonld', { topics: [] }),
        getFormState(env, code),
        getWebhookStatus(env, code),
      ]);

      const yamlMap = yamlFile ? parseYamlMap(yamlFile.content) : {};
      const state = savedState || {
        page: 1,
        fields: {
          title: yamlMap.title || '',
          draft: yamlMap.draft !== 'false',
          date: yamlMap.date || '2026-12-14',
          author: yamlMap.author || '',
          location: yamlMap.location || '',
          topics: yamlMap.topics ? yamlMap.topics.split(',').map((s) => s.trim()).filter(Boolean) : [],
        },
        errors: [],
      };

      const errors = [...(webhookState?.errors || []), ...(state.errors || [])];

      return renderFolderEditorPage({
        code,
        yamlText: yamlFile ? yamlFile.content : serializeYaml(state.fields),
        state,
        authors: authorsDoc.doc.authors || [],
        locations: locDoc.doc.locations || [],
        topics: topicsDoc.doc.topics || [],
        errors,
      });
    }

    const saveMatch = path.match(/^\/folder\/([a-zA-Z0-9]{3})\/save$/);
    if (saveMatch && req.method === 'POST') {
      const code = saveMatch[1];
      const form = await req.formData();
      const title = String(form.get('title') || '').trim();
      const topics = form.getAll('topics').map((t) => String(t).trim()).filter(Boolean);

      const nextState = {
        page: Number(form.get('page') || '1') || 1,
        fields: {
          title,
          draft: form.get('draft') === '1',
          date: String(form.get('date') || '2026-12-14'),
          author: String(form.get('author') || ''),
          location: String(form.get('location') || ''),
          topics,
        },
        errors: title ? [] : ['Title cannot be empty because folders are paired with title in the explorer.'],
      };

      await saveFormState(env, code, nextState);

      if (title && String(form.get('intent')) === 'write_yaml') {
        const existingYaml = await ghGetFile(env, storeRepo, `${code}/companion.yaml`);
        await ghPutFile(
          env,
          storeRepo,
          `${code}/companion.yaml`,
          serializeYaml(nextState.fields),
          `Update companion.yaml for ${code}`,
          existingYaml?.sha || null
        );
      }

      return new Response(null, { status: 302, headers: { Location: `/folder/${code}` } });
    }

    const deleteMatch = path.match(/^\/folder\/([a-zA-Z0-9]{3})\/delete$/);
    if (deleteMatch && req.method === 'POST') {
      const code = deleteMatch[1];
      const files = await ghListDir(env, storeRepo, code);
      for (const file of files) {
        if (file.type === 'file') {
          await ghDeleteFile(env, storeRepo, file.path, file.sha, `Delete ${file.path}`);
        }
      }
      return new Response(null, { status: 302, headers: { Location: '/' } });
    }

    return htmlResponse('Not Found', `<p class="err">Not found.</p><p><a href="/">Back to explorer</a></p>`, {
      authenticated: true,
      status: 404,
    });
  },
};
