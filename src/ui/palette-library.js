// A palette only holds the current view of the host's shared search records.
// Never publish late results after another store or document has taken over.
let current = null;
let loading = null;
let records = [];

export function refreshLibraryIndex(source, onProgress) {
  const request = {};
  current = request;
  records = [];
  loading = source
    .searchIndex()
    .then((index) => {
      if (current === request) records = index.searchable;
    })
    .catch(() => {})
    .finally(() => {
      if (current !== request) return;
      loading = null;
      onProgress();
    });
  return loading;
}

export function releaseLibraryIndex() {
  current = null;
  loading = null;
  records = [];
}

export function libraryIndexLoading() {
  return !!loading;
}

export function libraryRecords(excludeHoleId) {
  return records.filter((record) => record.holeId !== excludeHoleId);
}

export function libraryRecord(holeId, nodeId) {
  return records.find((record) => record.holeId === holeId && record.nodeId === nodeId);
}
