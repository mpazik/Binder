import type { ReactElement, ReactNode } from "react";
import { Autocomplete } from "@base-ui/react/autocomplete";

export type ResultListProps<T> = {
  name: string;
  getKey: (item: T) => string;
  getLabel: (item: T) => string;
  getHint: (item: T) => string | undefined;
  onPick: (item: T) => void;
  status: ReactNode;
};

export const ResultList = <T,>({
  name,
  getKey,
  getLabel,
  getHint,
  onPick,
  status,
}: ResultListProps<T>): ReactElement => (
  <Autocomplete.Portal>
    <Autocomplete.Positioner
      data-slot="binder-popup-position"
      align="start"
      sideOffset={4}
    >
      <Autocomplete.Popup data-slot="binder-results">
        <Autocomplete.List aria-label={name}>
          {(item: T) => {
            const hint = getHint(item);
            return (
              <Autocomplete.Item
                key={getKey(item)}
                value={item}
                data-slot="binder-result"
                onClick={() => onPick(item)}
              >
                <span data-slot="binder-result-label">{getLabel(item)}</span>
                {hint && <span data-slot="binder-result-hint">{hint}</span>}
              </Autocomplete.Item>
            );
          }}
        </Autocomplete.List>
        <Autocomplete.Status data-slot="binder-results-status">
          {status}
        </Autocomplete.Status>
      </Autocomplete.Popup>
    </Autocomplete.Positioner>
  </Autocomplete.Portal>
);
