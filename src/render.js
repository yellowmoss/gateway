export function escapeHtml(val) {
  return String(val ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function htmlResponse(title, bodyHtml, { authenticated = false, status = 200, headers = {} } = {}) {
  const nav = authenticated
    ? `<header style="display:flex;gap:0.75rem;align-items:center;flex-wrap:wrap;margin-bottom:1rem">
         <a href="/">Explorer</a>
         <a href="/upload">Add document</a>
         <a href="/config/authors">Authors</a>
         <a href="/config/locations">Locations</a>
         <a href="/config/topics">Topics</a>
         <form method="POST" action="/session/rotate" style="display:inline">
           <button type="submit">New session (revoke old)</button>
         </form>
         <form method="POST" action="/logout" style="display:inline">
           <button type="submit">Log out</button>
         </form>
       </header><hr>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>
    body{font-family:system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;line-height:1.45}
    .err{color:#b91c1c;font-weight:700}
    .field{margin-bottom:0.9rem}
    .sublink{display:inline-block;margin-top:0.25rem;font-size:0.9rem}
    pre{background:#f6f8fa;padding:0.75rem;overflow:auto}
  </style>
</head>
<body>
  ${nav}
  ${bodyHtml}
</body>
</html>`;

  return new Response(html, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers },
  });
}

export function renderLoginPage(errorMessage = '') {
  const err = errorMessage ? `<p class="err">${escapeHtml(errorMessage)}</p>` : '';
  return htmlResponse(
    'Gateway Login',
    `<h1>Gateway Sign In</h1>
     ${err}
     <form method="POST" action="/login">
       <div class="field">
         <label>Passphrase: <input type="password" name="passphrase" autocomplete="current-password" required></label>
       </div>
       <button type="submit">Unlock (28-day cookie)</button>
     </form>`,
    { authenticated: false }
  );
}

export function renderExplorerPage(rows, page, totalPages) {
  const items = rows.length
    ? rows
        .map(
          (r) =>
            `<li><strong>${escapeHtml(r.code)}</strong> — <a href="/folder/${escapeHtml(r.code)}">${escapeHtml(r.title)}</a> (${escapeHtml(r.date)})</li>`
        )
        .join('')
    : '<li>No folders found.</li>';

  const prev = page > 1 ? `<a href="/?page=${page - 1}">Previous</a>` : '';
  const next = page < totalPages ? `<a href="/?page=${page + 1}">Next</a>` : '';

  return htmlResponse(
    'Folder Explorer',
    `<h1>Documents</h1>
     <ul>${items}</ul>
     <p>Page ${page} of ${totalPages} ${prev} ${next}</p>`,
    { authenticated: true }
  );
}

export function renderUploadPage(errorMessage = '', noticeMessage = '') {
  const err = errorMessage ? `<p class="err">${escapeHtml(errorMessage)}</p>` : '';
  const notice = noticeMessage ? `<p>${escapeHtml(noticeMessage)}</p>` : '';
  return htmlResponse(
    'Add Document',
    `<p><a href="/">Go back</a></p>
     <h1>Add Document (.odt or .docx)</h1>
     ${err}
     ${notice}
     <form method="POST" action="/upload" enctype="multipart/form-data">
       <div class="field">
         <label>Document file: <input type="file" name="document" accept=".odt,.docx" required></label>
       </div>
       <button type="submit">Upload to webdata</button>
     </form>`,
    { authenticated: true }
  );
}

export function renderFolderEditorPage({ code, yamlText, state, authors, locations, topics, errors }) {
  const errorList = errors.length
    ? `<section><h2>Errors</h2><ul>${errors
        .map(
          (e) =>
            `<li class="err">${escapeHtml(
              typeof e === 'string'
                ? e
                : `${e.code || ''} ${e.message || ''} ${e.xml_path || ''} ${e.tag_text || ''}`
            )}</li>`
        )
        .join('')}</ul></section>`
    : '';

  const authorOpts = ['<option value="">-- select author --</option>']
    .concat(
      authors.map(
        (a) =>
          `<option value="${escapeHtml(a.username)}"${state.fields.author === a.username ? ' selected' : ''}>${escapeHtml(a.username)}</option>`
      )
    )
    .join('');

  const locationOpts = ['<option value="">-- select location --</option>']
    .concat(
      locations.map(
        (loc) =>
          `<option value="${escapeHtml(loc.id)}"${state.fields.location === loc.id ? ' selected' : ''}>${escapeHtml(loc.nameEn)} (${escapeHtml(loc.id)})</option>`
      )
    )
    .join('');

  const selectedTopics = new Set(state.fields.topics || []);
  const topicCheckboxes = topics.length
    ? topics
        .map(
          (t) =>
            `<label style="display:block"><input type="checkbox" name="topics" value="${escapeHtml(t.id)}"${
              selectedTopics.has(t.id) ? ' checked' : ''
            }> ${escapeHtml(t.nameEn || t.id)} <code>(${escapeHtml(t.id)})</code>${
              t.connectorOnly ? ' <em>[connector]</em>' : ''
            }</label>`
        )
        .join('')
    : '<p>No topics defined yet.</p>';

  return htmlResponse(
    `Folder ${code}`,
    `<div style="margin-bottom:1rem">
       <a href="/">Go back</a>
       <form method="POST" action="/folder/${escapeHtml(code)}/delete" style="display:inline;margin-left:1rem">
         <button type="submit">Delete document &amp; YAML</button>
       </form>
     </div>
     <h1>Folder ${escapeHtml(code)}</h1>
     <p><a href="/folder/${escapeHtml(code)}/document">Open document link</a></p>
     ${errorList}
     <h2>Companion YAML</h2>
     <pre>${escapeHtml(yamlText)}</pre>
     <h2>Edit Form (Page ${escapeHtml(state.page)})</h2>
     <form method="POST" action="/folder/${escapeHtml(code)}/save">
       <input type="hidden" name="page" value="${escapeHtml(state.page)}">
       <div class="field">
         <label>Title (required): <input type="text" name="title" value="${escapeHtml(state.fields.title)}" required></label>
       </div>
       <div class="field">
         <label><input type="checkbox" name="draft" value="1"${state.fields.draft ? ' checked' : ''}> Draft</label>
       </div>
       <div class="field">
         <label>Date: <input type="date" name="date" value="${escapeHtml(state.fields.date)}"></label>
       </div>
       <div class="field">
         <label>Author: <select name="author">${authorOpts}</select></label><br>
         <a class="sublink" href="/config/authors">Add / edit authors</a>
       </div>
       <div class="field">
         <label>Location: <select name="location">${locationOpts}</select></label><br>
         <a class="sublink" href="/config/locations">Add / edit location tree</a>
       </div>
       <div class="field">
         <fieldset>
           <legend>Topics</legend>
           ${topicCheckboxes}
         </fieldset>
         <a class="sublink" href="/config/topics">Add / edit topic graph</a>
       </div>
       <button type="submit" name="intent" value="save_state">Save form state</button>
       <button type="submit" name="intent" value="write_yaml">Save &amp; write YAML</button>
     </form>`,
    { authenticated: true }
  );
}

export function renderAuthorsPage({ authors, errorMessage = '', noticeMessage = '' }) {
  const err = errorMessage ? `<p class="err">${escapeHtml(errorMessage)}</p>` : '';
  const notice = noticeMessage ? `<p>${escapeHtml(noticeMessage)}</p>` : '';

  const rows = authors.length
    ? authors
        .map(
          (a) =>
            `<li>
               <strong>${escapeHtml(a.username)}</strong> (<code>${escapeHtml(a.id)}</code>)
               <form method="POST" action="/config/authors" style="display:inline;margin-left:0.5rem">
                 <input type="hidden" name="action" value="delete">
                 <input type="hidden" name="username" value="${escapeHtml(a.username)}">
                 <button type="submit">Delete</button>
               </form>
             </li>`
        )
        .join('')
    : '<li>No authors yet.</li>';

  return htmlResponse(
    'Authors Index',
    `<p><a href="/">Go back to explorer</a></p>
     <h1>Authors</h1>
     ${err}
     ${notice}
     <form method="POST" action="/config/authors">
       <input type="hidden" name="action" value="add">
       <div class="field">
         <label>Unique username: <input type="text" name="username" required></label>
       </div>
       <button type="submit">Add author</button>
     </form>
     <h2>Existing Authors</h2>
     <ul>${rows}</ul>`,
    { authenticated: true }
  );
}

export function renderLocationsPage({ country, query, locations, errorMessage = '', noticeMessage = '' }) {
  const err = errorMessage ? `<p class="err">${escapeHtml(errorMessage)}</p>` : '';
  const notice = noticeMessage ? `<p>${escapeHtml(noticeMessage)}</p>` : '';

  const filtered = query
    ? locations.filter((loc) =>
        [loc.id, loc.nameEn, loc.nameLocal, loc.wikidataId, loc.plusCode, loc.parent]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(query.toLowerCase()))
      )
    : locations;

  const list = filtered.length
    ? filtered
        .map(
          (loc) =>
            `<li>
               <strong>${escapeHtml(loc.nameEn)}</strong> (${escapeHtml(loc.nameLocal || loc.nameEn)}) —
               URI: <code>${escapeHtml(loc.id)}</code> | Parent: <code>${escapeHtml(loc.parent || 'world')}</code> |
               Coords: ${escapeHtml(loc.lat)}, ${escapeHtml(loc.lon)}
               ${loc.wikidataId ? ` | Wikidata: ${escapeHtml(loc.wikidataId)}` : ''}
               ${loc.plusCode ? ` | Plus Code: ${escapeHtml(loc.plusCode)}` : ''}
             </li>`
        )
        .join('')
    : '<li>No matching locations in this country file.</li>';

  return htmlResponse(
    'Locations Tree',
    `<p><a href="/">Go back to explorer</a></p>
     <h1>Locations (${escapeHtml(country)})</h1>
     ${err}
     ${notice}
     <form method="GET" action="/config/locations">
       <div class="field">
         <label>Country code (e.g. gb, us, fr): <input type="text" name="country" value="${escapeHtml(country)}" required></label>
         <label style="margin-left:0.75rem">Search: <input type="text" name="q" value="${escapeHtml(query)}"></label>
         <button type="submit">Load / Filter</button>
       </div>
     </form>
     <h2>Add Location</h2>
     <form method="POST" action="/config/locations">
       <input type="hidden" name="country" value="${escapeHtml(country)}">
       <div class="field">
         <label>Location URI (id): <input type="text" name="id" placeholder="https://example.org/location/..." required></label>
       </div>
       <div class="field">
         <label>Name (English): <input type="text" name="nameEn" required></label>
       </div>
       <div class="field">
         <label>Name (Local language): <input type="text" name="nameLocal"></label>
       </div>
       <div class="field">
         <label>Latitude: <input type="text" name="lat" required></label>
       </div>
       <div class="field">
         <label>Longitude: <input type="text" name="lon" required></label>
       </div>
       <div class="field">
         <label>Wikidata ID (optional): <input type="text" name="wikidataId"></label>
       </div>
       <div class="field">
         <label>Google Plus Code (optional): <input type="text" name="plusCode"></label>
       </div>
       <div class="field">
         <label>Parent URI (default "world"): <input type="text" name="parent" value="world"></label>
       </div>
       <button type="submit">Add location</button>
     </form>
     <h2>Locations in ${escapeHtml(country)}</h2>
     <ul>${list}</ul>`,
    { authenticated: true }
  );
}

export function renderTopicsPage({ topics, errorMessage = '', noticeMessage = '' }) {
  const err = errorMessage ? `<p class="err">${escapeHtml(errorMessage)}</p>` : '';
  const notice = noticeMessage ? `<p>${escapeHtml(noticeMessage)}</p>` : '';

  const opts = topics
    .map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.nameEn || t.id)} (${escapeHtml(t.id)})</option>`)
    .join('');

  const list = topics.length
    ? topics
        .map((t) => {
          const edges = (t.edges || []).join(', ') || 'none';
          const docs = (t.documents || []).join(', ') || 'none';
          const role = t.connectorOnly ? 'connector-only' : 'topic node';
          return `<li>
            <strong>${escapeHtml(t.nameEn || t.id)}</strong> [<code>${escapeHtml(t.id)}</code>] — <em>${role}</em><br>
            Bi-directed links: ${escapeHtml(edges)} | Documents: ${escapeHtml(docs)}
          </li>`;
        })
        .join('')
    : '<li>No topics yet.</li>';

  return htmlResponse(
    'Topics Graph',
    `<p><a href="/">Go back to explorer</a></p>
     <h1>Topics Graph</h1>
     ${err}
     ${notice}
     <h2>Add Topic Node</h2>
     <form method="POST" action="/config/topics">
       <input type="hidden" name="action" value="add_topic">
       <div class="field">
         <label>Topic URI (id): <input type="text" name="id" placeholder="https://example.org/topic/..." required></label>
       </div>
       <div class="field">
         <label>Label (English): <input type="text" name="nameEn" required></label>
       </div>
       <div class="field">
         <label><input type="checkbox" name="connectorOnly" value="1"> Connector-only node (no documents)</label>
       </div>
       <button type="submit">Add topic</button>
     </form>
     <h2>Link Topics Bi-Directionally</h2>
     <form method="POST" action="/config/topics">
       <input type="hidden" name="action" value="link_topics">
       <div class="field">
         <label>Topic A: <select name="uriA">${opts}</select></label>
       </div>
       <div class="field">
         <label>Topic B: <select name="uriB">${opts}</select></label>
       </div>
       <button type="submit">Connect both ways</button>
     </form>
     <h2>Existing Topics</h2>
     <ul>${list}</ul>`,
    { authenticated: true }
  );
}
