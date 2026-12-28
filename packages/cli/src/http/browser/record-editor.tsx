import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import {
  createHttpDataSource,
  type FieldEditorProps,
  RelationEditor,
  TransactionEditor,
} from "@binder.do/react";
import {
  createUid,
  type FieldChangesetInput,
  getRelationRef,
} from "@binder/repo/model";

const dataSource = createHttpDataSource();

const LinkedRecordEditor = (props: FieldEditorProps): ReactElement => {
  const ref = props.value == null ? undefined : getRelationRef(props.value);
  return (
    <div className="linked-record">
      <RelationEditor {...props} />
      {ref && (
        <a className="link" href={`/records/${encodeURIComponent(ref)}`}>
          Open
        </a>
      )}
    </div>
  );
};

const editors = { relation: LinkedRecordEditor };

export const mountRecordEditor = (
  container: HTMLElement,
  onSaved: (uid: string) => void,
) => {
  const root = createRoot(container);
  let editorCount = 0;

  const show = (uid: string, record: FieldChangesetInput) =>
    root.render(
      <TransactionEditor
        key={editorCount++}
        dataSource={dataSource}
        proposal={{ records: [record] }}
        editors={editors}
        onSaved={() => onSaved(uid)}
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
