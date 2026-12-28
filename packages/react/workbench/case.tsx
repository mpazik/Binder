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
  wide,
  ...options
}: CaseOptions & {
  title: string;
  children: ReactNode;
  wide?: boolean;
}): ReactElement => (
  <section
    {...caseMarker(caseId(location.pathname, title), options)}
    className="space-y-4 border-t border-line py-6"
  >
    <h2 className="text-sm font-semibold">{title}</h2>
    <div className={`grid items-start gap-8 ${wide ? "" : "md:grid-cols-2"}`}>
      {children}
    </div>
  </section>
);

/** Use it once per page: opening a second list closes the first one. */
export const Opened = ({ children }: { children: ReactNode }): ReactElement => {
  const container = useRef<HTMLDivElement>(null);
  const isOpened = useRef(false);
  useEffect(() => {
    if (isOpened.current) return;
    isOpened.current = true;
    const input = container.current?.querySelector("input");
    input?.focus();
    input?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    input?.click();
  }, []);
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
  search,
  editors,
}: {
  field: FieldDef;
  attrs?: FieldAttrDef;
  value?: FieldValue;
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
      search={search}
      editors={editors}
    />
  );
};
