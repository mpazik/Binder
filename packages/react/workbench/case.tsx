import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import type { FieldAttrDef, FieldDef, FieldValue } from "@binder/repo/model";
import { caseId, caseMarker, type CaseOptions } from "ui-visual/case";
import {
  Field,
  type FieldEditors,
  type RecordSearch,
  validateField,
} from "../src/index.ts";

export const Case = ({
  title,
  children,
  ...options
}: CaseOptions & { title: string; children: ReactNode }): ReactElement => (
  <section
    {...caseMarker(caseId(location.pathname, title), options)}
    className="space-y-4 border-t border-line py-6"
  >
    <h2 className="text-sm font-semibold">{title}</h2>
    <div className="grid items-start gap-6 md:grid-cols-2">{children}</div>
  </section>
);

export const Opened = ({
  selector = "input",
  children,
}: {
  selector?: string;
  children: ReactNode;
}): ReactElement => {
  const container = useRef<HTMLDivElement>(null);
  const isOpened = useRef(false);
  useEffect(() => {
    if (isOpened.current) return;
    isOpened.current = true;
    container.current?.querySelector<HTMLElement>(selector)?.click();
  }, [selector]);
  return (
    <div ref={container} className="workbench-open">
      {children}
    </div>
  );
};

export const Example = ({
  field,
  attrs,
  value: initialValue,
  readOnly,
  search,
  editors,
}: {
  field: FieldDef;
  attrs?: FieldAttrDef;
  value?: FieldValue;
  readOnly?: boolean;
  search?: RecordSearch;
  editors?: FieldEditors;
}): ReactElement => {
  const [value, setValue] = useState(initialValue);
  return (
    <Field
      field={field}
      attrs={attrs}
      value={value}
      onChange={setValue}
      errors={validateField(field, value, attrs)}
      readOnly={readOnly}
      search={search}
      editors={editors}
    />
  );
};
