function selectionKey(organization, project) {
  return `prdesk.selection.${organization}.${project}`;
}

export function saveSelection(store, organization, project, ids) {
  store.set(selectionKey(organization, project), JSON.stringify([...ids]));
}

export function loadSelection(store, organization, project) {
  try {
    const saved = JSON.parse(store.get(selectionKey(organization, project), '[]'));
    return new Set(Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

export function orderRepositories(repositories, selected) {
  return [...repositories].sort((a, b) => Number(selected.has(b.id)) - Number(selected.has(a.id)));
}

export function filterRepositories(repositories, query) {
  const search = query.trim().toLocaleLowerCase();
  return repositories.filter(repo => repo.name.toLocaleLowerCase().includes(search));
}
