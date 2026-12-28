import { createRoot } from "react-dom/client";
import {
  createHttpDataSource,
  createHttpStage,
  TransactionEditor,
  type UnsavedChanges,
} from "@binder.do/react";
import { createUid, type FieldChangesetInput } from "@binder/repo/model";

const dataSource = createHttpDataSource();

const getRecordHref = (uidOrKey: string): string =>
  `/records/${encodeURIComponent(uidOrKey)}`;

type RecordEditorOptions = {
  onSaved: (
    uid: string,
    result: { hasWarnings: boolean; isClosed: boolean },
  ) => void;
  onUnsavedChange: (unsaved: UnsavedChanges | null) => void;
  onStageChange: (change: "edited" | "applied" | "discarded") => void;
};

export const mountRecordEditor = (
  container: HTMLElement,
  { onSaved, onUnsavedChange, onStageChange }: RecordEditorOptions,
) => {
  const root = createRoot(container);
  let openedId = 0;

  const show = (uid: string, record: FieldChangesetInput) => {
    openedId += 1;
    const id = openedId;
    root.render(
      <TransactionEditor
        key={id}
        dataSource={dataSource}
        proposal={{ records: [record] }}
        getRecordHref={getRecordHref}
        onSaved={({ warnings }) =>
          onSaved(uid, {
            hasWarnings: warnings.length > 0,
            isClosed: id !== openedId,
          })
        }
        onUnsavedChange={onUnsavedChange}
      />,
    );
  };

  return {
    showStored: (uid: string) => show(uid, { $ref: uid }),
    showNew: (type: string) => {
      const uid = createUid();
      show(uid, { type, uid });
    },
    showStage: (name: string) => {
      openedId += 1;
      root.render(
        <TransactionEditor
          key={openedId}
          dataSource={dataSource}
          stage={createHttpStage(name)}
          getRecordHref={getRecordHref}
          onStaged={() => onStageChange("edited")}
          onSaved={() => onStageChange("applied")}
          onDiscarded={() => onStageChange("discarded")}
          onUnsavedChange={onUnsavedChange}
        />,
      );
    },
    clear: () => {
      openedId += 1;
      root.render(null);
    },
  };
};
