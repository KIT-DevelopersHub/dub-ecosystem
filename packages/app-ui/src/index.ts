// @dub/app-ui — DevHub application composite layer (②).
//
// Domain-aware, DATA-INJECTED React components built by composing @dub/ui
// primitives (①) + @dub/tokens. Reused across the FE2〜FE7 apps. This package
// never fetches data, owns no router, and holds no app state — callers pass data
// (roles, candidates, values) and behavior in via props/children/hooks.
//
// See docs/FRONTEND_GUIDE.md for the taxonomy and the "how to add a composite"
// procedure.

export {
  EmailAddressSelect,
  type EmailAddressSelectProps,
} from "./components/EmailAddressSelect";
export {
  useEmailAddressInput,
  defaultFormatToken,
  type EmailToken,
  type EmailParseResult,
  type UseEmailAddressInputArgs,
  type EmailAddressInput,
} from "./hooks/useEmailAddressInput";
export {
  useListKeyboardNav,
  type UseListKeyboardNavArgs,
  type ListKeyboardNav,
} from "./hooks/useListKeyboardNav";

export { ChipSelect, type ChipSelectProps, type ChipSelectOption } from "./components/ChipSelect";
export { RolePicker, type RolePickerProps, type RoleOption } from "./components/RolePicker";
export { DialogActions, type DialogActionsProps } from "./components/DialogActions";
export { FormError, type FormErrorProps } from "./components/FormError";
export { DraftRestoredNotice, type DraftRestoredNoticeProps } from "./components/DraftRestoredNotice";

export { useDebouncedValue } from "./hooks/useDebouncedValue";
export {
  useClientFilter,
  normalizeSearchText,
  matchesSearch,
  type ClientFilter,
} from "./hooks/useClientFilter";

export {
  useDraftAutosave,
  peekDraft,
  type UseDraftAutosaveOptions,
  type DraftAutosave,
} from "./hooks/useDraftAutosave";

export {
  useUndoRedo,
  useUndoRedoHotkeys,
  type UndoableCommand,
  type UndoRedo,
  type UseUndoRedoOptions,
  type UndoRedoHotkeysOptions,
} from "./hooks/useUndoRedo";

export {
  AccountMailDialog,
  ACCOUNT_MAIL_APP_URL,
  isDevhubAddress,
  type AccountMailDialogProps,
} from "./components/AccountMailDialog";

export {
  SearchableMenu,
  type SearchableMenuProps,
  type SearchableMenuItem,
} from "./components/SearchableMenu";
export { ImpersonateConfirmDialog, type ImpersonateConfirmDialogProps } from "./components/ImpersonateConfirmDialog";

export { AiSidePanel, type AiSidePanelProps, type AiPanelContext, type AiChatSend } from "./components/AiSidePanel";
export { AI_ASSISTANT_AVAILABLE, AI_CHAT_AVAILABLE, AI_UNAVAILABLE_MESSAGE, AI_SERVER_STOPPED_MESSAGE } from "./ai/aiRelease";
