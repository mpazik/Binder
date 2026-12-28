import { mountRecordEditor } from "./record-editor.tsx";

const apiFetch = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(await res.text());
  return res.json();
};

const api = {
  getRecords: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return apiFetch(`/api/records${qs ? "?" + qs : ""}`);
  },
  getRecord: (ref) => apiFetch(`/api/records/${encodeURIComponent(ref)}`),
  getStages: () => apiFetch("/api/stages"),
};

let activeType = null;
let activeUid = null;
let activeStage = null;
let stages = [];
let records = [];
let searchTimer = null;
let schema = null;
let activeFilters = {};

const loadSchema = async () => {
  schema = await apiFetch("/api/schema");
  return schema;
};

const getTypeKeys = () => (schema ? Object.keys(schema.types).sort() : []);

const getTypeFields = (typeKey) => {
  const t = schema?.types?.[typeKey];
  if (!t) return [];
  return t.fields.map((keyOrKeyWithAttrs) => {
    const [key, attrs = {}] = [keyOrKeyWithAttrs].flat();
    return { key, attrs };
  });
};

const getFieldDef = (key) => schema?.fields?.[key];

const getOptionsAllowedByType = (def, attrs) => {
  const options = def?.options ?? [];
  if (!options.length || !attrs) return options;
  let out = options;
  if (Array.isArray(attrs.only) && attrs.only.length) {
    const allowed = new Set(attrs.only);
    out = out.filter((o) => allowed.has(o.key));
  }
  if (Array.isArray(attrs.exclude) && attrs.exclude.length) {
    const denied = new Set(attrs.exclude);
    out = out.filter((o) => !denied.has(o.key));
  }
  return out;
};

const renderTypeList = (types) => {
  const el = document.getElementById("type-list");
  if (!types.length) {
    el.innerHTML = '<div class="loading">No types</div>';
    return;
  }
  el.innerHTML = types
    .map(
      (t) =>
        `<div class="type-item${t === activeType ? " active" : ""}" data-type="${esc(t)}">${esc(t)}</div>`,
    )
    .join("");
  el.querySelectorAll(".type-item").forEach((item) =>
    item.addEventListener("click", async () => {
      if (await canCloseEditor()) await selectType(item.dataset.type);
    }),
  );
};

const describeStageChanges = ({ records, configs }) =>
  [
    `${records} ${records === 1 ? "record" : "records"}`,
    configs && `${configs} configuration`,
  ]
    .filter(Boolean)
    .join(", ");

const renderStageList = () => {
  document.getElementById("stages").hidden = stages.length === 0;
  document.getElementById("stage-list").innerHTML = stages
    .map(
      (stage) =>
        `<a class="stage-item" href="${esc(getStagePath(stage.name))}"${stage.name === activeStage ? ' aria-current="page"' : ""}>
  <div>${esc(stage.message ?? stage.name)}</div>
  <div class="stage-changes">${esc(describeStageChanges(stage))}</div>
</a>`,
    )
    .join("");
};

const loadStages = async () => {
  try {
    stages = await api.getStages();
    renderStageList();
  } catch (e) {
    document.getElementById("stages").hidden = false;
    document.getElementById("stage-list").innerHTML =
      `<div class="error-msg">${esc(e.message)}</div>`;
  }
};

const setActiveStage = (name) => {
  activeStage = name;
  renderStageList();
};

const fetchRecords = async (type) => {
  const data = await api.getRecords({ type, limit: "100" });
  return data.items;
};

const MAX_OPTIONS_SHOWN_AS_PILLS = 3;

const describeTypeFields = (typeKey) =>
  getTypeFields(typeKey).map((f) => ({
    key: f.key,
    attrs: f.attrs,
    def: getFieldDef(f.key),
  }));

const getOptionFieldsForType = (typeKey) =>
  describeTypeFields(typeKey).filter(
    ({ def }) => def && def.dataType === "option" && !def.allowMultiple,
  );

const getIdentifierListFieldsForType = (typeKey) =>
  describeTypeFields(typeKey).filter(
    ({ def }) =>
      def &&
      def.dataType === "plaintext" &&
      def.allowMultiple &&
      def.plaintextFormat === "identifier",
  );

const collectDistinctValues = (items, fieldKey) => {
  const out = new Set();
  for (const item of items) {
    const v = item[fieldKey];
    if (v == null) continue;
    if (Array.isArray(v)) v.forEach((x) => x != null && out.add(String(x)));
    else out.add(String(v));
  }
  return [...out].sort();
};

const renderOptionFilter = ({ key, attrs, def }) => {
  const selected = activeFilters[key] ?? "";
  const options = getOptionsAllowedByType(def, attrs);
  const label = `<span class="filter-label">${esc(def.name ?? key)}</span>`;

  if (options.length > MAX_OPTIONS_SHOWN_AS_PILLS) {
    const opts = [
      `<option value="">All</option>`,
      ...options.map(
        (o) =>
          `<option value="${esc(o.key)}"${selected === o.key ? " selected" : ""}>${esc(o.name ?? o.key)}</option>`,
      ),
    ].join("");
    return `
      <div class="filter-row">
        ${label}
        <select class="filter-select${selected ? " active" : ""}" data-field="${esc(key)}">${opts}</select>
      </div>`;
  }

  const pills = [
    `<span class="filter-pill${!selected ? " active" : ""}" data-field="${esc(key)}" data-value="">All</span>`,
    ...options.map(
      (o) =>
        `<span class="filter-pill${selected === o.key ? " active" : ""}" data-field="${esc(key)}" data-value="${esc(o.key)}">${esc(o.name ?? o.key)}</span>`,
    ),
  ].join("");
  return `
    <div class="filter-row">
      ${label}
      ${pills}
    </div>`;
};

const renderTagFilter = ({ key, def }) => {
  const selected = activeFilters[key] ?? "";
  const values = collectDistinctValues(records, key);
  if (!values.length && !selected) return "";
  const opts = [
    `<option value="">All</option>`,
    ...values.map(
      (v) =>
        `<option value="${esc(v)}"${selected === v ? " selected" : ""}>${esc(v)}</option>`,
    ),
  ].join("");
  return `
    <div class="filter-row">
      <span class="filter-label">${esc(def.name ?? key)}</span>
      <select class="filter-select${selected ? " active" : ""}" data-field="${esc(key)}">${opts}</select>
    </div>`;
};

const renderFilterBar = () => {
  const el = document.getElementById("filter-wrap");
  if (!activeType) {
    el.innerHTML = "";
    return;
  }
  const rows = [
    ...getOptionFieldsForType(activeType).map(renderOptionFilter),
    ...getIdentifierListFieldsForType(activeType).map(renderTagFilter),
  ].filter(Boolean);
  el.innerHTML = rows.join("");

  el.querySelectorAll(".filter-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const field = pill.dataset.field;
      const value = pill.dataset.value || null;
      if (activeFilters[field] === value) return;
      activeFilters[field] = value;
      renderFilterBar();
      refreshList();
    });
  });

  el.querySelectorAll(".filter-select").forEach((sel) => {
    sel.addEventListener("change", () => {
      activeFilters[sel.dataset.field] = sel.value || null;
      renderFilterBar();
      refreshList();
    });
  });
};

const recordMatchesFilters = (record) => {
  for (const [field, value] of Object.entries(activeFilters)) {
    if (!value) continue;
    const v = record[field];
    const matches = Array.isArray(v)
      ? v.map(String).includes(value)
      : String(v ?? "") === value;
    if (!matches) return false;
  }
  return true;
};

const recordMatchesSearch = (record, query) => {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    record.key?.toLowerCase().includes(q) ||
    record.title?.toLowerCase().includes(q)
  );
};

const refreshList = () => {
  const query = document.getElementById("search").value;
  const filtered = records.filter(
    (r) => recordMatchesFilters(r) && recordMatchesSearch(r, query),
  );
  renderRecordList(filtered);
};

const renderRecordList = (items) => {
  const el = document.getElementById("record-list");
  if (!items.length) {
    el.innerHTML = '<div class="loading">No records</div>';
    return;
  }
  el.innerHTML = items
    .map((r) => {
      const name = r.key ?? r.uid;
      return `<div class="record-item${r.uid === activeUid ? " active" : ""}" data-uid="${esc(r.uid)}">
  <div class="record-key">${esc(name)}</div>
  <div class="record-title">${esc(r.title ?? r.name ?? name)}</div>
</div>`;
    })
    .join("");
  el.querySelectorAll(".record-item").forEach((item) =>
    item.addEventListener("click", async () => {
      if (await canCloseEditor()) await openByRef(item.dataset.uid);
    }),
  );
};

const setStatus = (text) => {
  document.getElementById("detail-status").textContent = text;
};

const setHeader = (text) => {
  document.getElementById("detail-header").textContent = text;
};

let unsaved = null;

const editor = mountRecordEditor(document.getElementById("detail-content"), {
  onUnsavedChange: (next) => {
    unsaved = next;
  },
  onSaved: async (uid, { hasWarnings, isClosed }) => {
    records = await fetchRecords(activeType);
    renderFilterBar();
    if (isClosed) {
      refreshList();
      return;
    }
    if (hasWarnings) {
      // The saved editor shows the warnings. A new one would remove them.
      activeUid = uid;
      refreshList();
      return;
    }
    await openByRef(uid);
    setStatus("Saved");
    // The pressed save button disappears with the saved editor.
    document.getElementById("detail-status").focus();
  },
  onStageChange: async (change) => {
    await loadStages();
    if (change !== "applied") return;
    await loadSchema();
    renderTypeList(getTypeKeys());
    if (!activeType) return;
    records = await fetchRecords(activeType);
    renderFilterBar();
    refreshList();
  },
});

const leaveDialog = document.getElementById("leave-dialog");
const leaveDialogTexts = {
  edited: {
    title: "Discard your changes?",
    text: "The changes to this record are not saved.",
    stay: "Keep editing",
    leave: "Discard",
  },
  unconfirmed: {
    title: "Leave before the save is confirmed?",
    text: "The server has not answered yet, so it is not known if your changes were saved. If you leave, you cannot try again.",
    stay: "Stay",
    leave: "Leave",
  },
};

const canCloseEditor = async () => {
  if (!unsaved) return true;
  const { title, text, stay, leave } = leaveDialogTexts[unsaved];
  const isStageEdited = activeStage !== null && unsaved === "edited";
  document.getElementById("leave-title").textContent = title;
  document.getElementById("leave-text").textContent = isStageEdited
    ? "Your edits are not saved to the stage. The stage itself stays."
    : text;
  document.getElementById("stay").textContent = stay;
  document.getElementById("leave").textContent = leave;
  // Escape closes the dialog without a new value.
  leaveDialog.returnValue = "stay";
  leaveDialog.showModal();
  await new Promise((resolve) => {
    leaveDialog.onclose = () => {
      // The event of an earlier question can arrive while this one is open.
      if (!leaveDialog.open) resolve();
    };
  });
  if (leaveDialog.returnValue !== "leave") return false;
  unsaved = null;
  return true;
};

window.addEventListener("beforeunload", (event) => {
  if (unsaved) event.preventDefault();
});

const closeDetail = (message) => {
  activeUid = null;
  setActiveStage(null);
  setHeader("");
  setStatus(message);
  editor.clear();
};

const detailContent = document.getElementById("detail-content");
detailContent.addEventListener("click", async (event) => {
  const link = event.target.closest('a[href^="/records/"]');
  const opensNewTab = event.metaKey || event.ctrlKey || event.shiftKey;
  if (!link || opensNewTab) return;
  event.preventDefault();
  if (await canCloseEditor()) await openByRef(getRefFromPath(link.pathname));
});

document.getElementById("new-record").addEventListener("click", async () => {
  if (!(await canCloseEditor())) return;
  activeUid = null;
  setActiveStage(null);
  refreshList();
  setHeader("");
  setStatus("");
  editor.showNew(activeType);
});

document
  .getElementById("stage-list")
  .addEventListener("click", async (event) => {
    const link = event.target.closest("a");
    const opensNewTab = event.metaKey || event.ctrlKey || event.shiftKey;
    if (!link || opensNewTab) return;
    event.preventDefault();
    if (await canCloseEditor()) openStage(getStageFromPath(link.pathname));
  });

// Other programs add stages while this page is open.
window.addEventListener("focus", () => loadStages());

const getStagePath = (name) => "/stages/" + encodeURIComponent(name);

const getStageFromPath = (path) => {
  const m = path.match(/^\/stages\/(.+)$/);
  return m ? decodeURIComponent(m[1]) : null;
};

const getRefFromPath = (path) => {
  const m = path.match(/^\/records\/(.+)$/);
  return m ? decodeURIComponent(m[1]) : null;
};

let historyIndex = history.state?.index ?? 0;
history.replaceState({ index: historyIndex }, "");

const pushUrl = (url) => {
  if (location.pathname === url) return;
  historyIndex += 1;
  history.pushState({ index: historyIndex }, "", url);
};

const openStage = (name) => {
  pushUrl(getStagePath(name));
  activeUid = null;
  setActiveStage(name);
  if (activeType) refreshList();
  setHeader("");
  setStatus("");
  editor.showStage(name);
};

const openPath = async (path) => {
  const stage = getStageFromPath(path);
  const ref = getRefFromPath(path);
  if (stage) openStage(stage);
  else if (ref) await openByRef(ref);
  return Boolean(stage || ref);
};

const openByRef = async (ref) => {
  let record;
  try {
    record = await api.getRecord(ref);
  } catch {
    closeDetail("Record not found: " + ref);
    refreshList();
    return;
  }
  pushUrl("/records/" + encodeURIComponent(record.key ?? record.uid));
  setActiveStage(null);
  if (record.type !== activeType) await loadType(record.type);
  activeUid = record.uid;
  refreshList();
  setHeader(`uid: ${record.uid}`);
  setStatus("");
  editor.showStored(record.uid);
};

let finishReturn = null;

const returnInHistory = (steps) =>
  new Promise((resolve) => {
    finishReturn = resolve;
    history.go(steps);
  });

window.addEventListener("popstate", async (event) => {
  if (finishReturn) {
    finishReturn();
    finishReturn = null;
    return;
  }
  const index = event.state?.index ?? 0;
  if (!unsaved) {
    historyIndex = index;
    await openPath(location.pathname);
    return;
  }
  // The browser changes the address before it sends this event.
  const steps = index - historyIndex;
  await returnInHistory(-steps);
  if (!leaveDialog.open && (await canCloseEditor())) history.go(steps);
});

const loadType = async (type) => {
  activeType = type;
  activeFilters = {};
  renderTypeList(getTypeKeys());
  document.getElementById("new-record").disabled = false;
  document.getElementById("record-list").innerHTML =
    '<div class="loading">Loading…</div>';
  records = await fetchRecords(type);
  renderFilterBar(); // depends on loaded records for tag values
  refreshList();
};

const selectType = async (type) => {
  closeDetail("Select a record");
  await loadType(type);
};

document.getElementById("search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (!activeType) return;
    refreshList();
  }, 150);
});

const esc = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

(async () => {
  try {
    await loadSchema();
    const types = getTypeKeys();
    renderTypeList(types);
    await loadStages();
    const isOpened = await openPath(location.pathname);
    if (!isOpened && types.length) await selectType(types[0]);
  } catch (e) {
    document.getElementById("type-list").innerHTML =
      `<div class="error-msg">${esc(e.message)}</div>`;
  }
})();
