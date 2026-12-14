function formKey(folder) {
  return `form:${folder}`;
}

function webhookKey(folder) {
  return `webhook:${folder}`;
}

export async function getFormState(env, folder) {
  if (!env.STATE_KV) return null;
  return env.STATE_KV.get(formKey(folder), { type: 'json' });
}

export async function saveFormState(env, folder, stateTree) {
  if (!env.STATE_KV) return null;
  const payload = {
    folder,
    page: Number(stateTree.page || 1),
    updatedAt: new Date().toISOString(),
    fields: {
      title: String(stateTree.fields?.title || ''),
      draft: Boolean(stateTree.fields?.draft),
      date: String(stateTree.fields?.date || '2026-12-14'),
      author: String(stateTree.fields?.author || ''),
      location: String(stateTree.fields?.location || ''),
      topics: Array.isArray(stateTree.fields?.topics) ? stateTree.fields.topics : [],
    },
    errors: Array.isArray(stateTree.errors) ? stateTree.errors : [],
  };
  await env.STATE_KV.put(formKey(folder), JSON.stringify(payload));
  return payload;
}

export async function getWebhookStatus(env, folder) {
  if (!env.STATE_KV) return null;
  return env.STATE_KV.get(webhookKey(folder), { type: 'json' });
}

export async function saveWebhookStatus(env, folder, statusTree) {
  if (!env.STATE_KV) return null;
  const payload = {
    folder,
    receivedAt: new Date().toISOString(),
    valid: Boolean(statusTree.valid),
    hasFatalError: Boolean(statusTree.hasFatalError),
    errors: Array.isArray(statusTree.errors) ? statusTree.errors : [],
    companionYaml: statusTree.companionYaml || '',
  };
  await env.STATE_KV.put(webhookKey(folder), JSON.stringify(payload));
  return payload;
}
