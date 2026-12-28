import { createRoot } from "react-dom/client";
import { createHttpDataSource, TransactionEditor } from "@binder.do/react";
import { createUid, type FieldChangesetInput } from "@binder/repo/model";

const dataSource = createHttpDataSource();

const getRecordHref = (uidOrKey: string): string =>
  `/records/${encodeURIComponent(uidOrKey)}`;

export const mountRecordEditor = (
  container: HTMLElement,
  onSaved: (uid: string, hasWarnings: boolean) => void,
) => {
  const root = createRoot(container);
  let editorCount = 0;

  const show = (uid: string, record: FieldChangesetInput) =>
    root.render(
      <TransactionEditor
        key={editorCount++}
        dataSource={dataSource}
        proposal={{ records: [record] }}
        getRecordHref={getRecordHref}
        onSaved={({ warnings }) => onSaved(uid, warnings.length > 0)}
      />,
    );

  return {
    showStored: (uid: string) => show(uid, { $ref: uid }),
    showNew: (type: string) => {
      const uid = createUid();
      show(uid, { type, uid });
    },
    clear: () => root.render(null),
  };
};
