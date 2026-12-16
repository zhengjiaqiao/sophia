/// 展示组件库：只吃 props，不碰 api，不含业务逻辑。
/// 实现依据是 docs/DESIGN.md（视觉 V4），视觉对照是 V4 画板；每个组件的活样张在 `src/ui/gallery/`（`npm run gallery`）。
/// 样式与 token 在这里一次性引进来，用组件的页面不必自己 import css。
import "./ui.css";

// ---- 键 ----
export { Button, IconButton, AddButton } from "./Button.tsx";
export type {
  ButtonProps,
  ButtonSize,
  ButtonVariant,
  IconButtonProps,
  AddButtonProps,
} from "./Button.tsx";

// ---- 提示与反馈 ----
export {
  Tooltip,
  ReasonTip,
  TipLines,
  TruncTip,
  isClipped,
  TIP_DELAY_MS,
  PINNED_TIP_MS,
  TIP_IDLE,
  nextTip,
  tipCeiling,
} from "./Tooltip.tsx";
export type { TipEvent, TipFit, TipState, TooltipProps } from "./Tooltip.tsx";

export {
  Toast,
  ToastCount,
  TOAST_DWELL_MS,
  CELL_TOAST_DWELL_MS,
  setHoldActionToasts,
} from "./Toast.tsx";
export type {
  ToastAction,
  ToastAgent,
  ToastBusyProps,
  ToastKind,
  ToastLease,
  ToastProps,
} from "./Toast.tsx";
export { CornerToast, FloatingToast, ToastHost, ToastStack } from "./FloatingToast.tsx";
export type { FloatingToastProps, ToastPlacement } from "./FloatingToast.tsx";

export {
  NoticePanel,
  NoticeQueueLive,
  NoticeQueueMore,
  noticeQueueOrder,
  useNoticeQueue,
} from "./NoticePanel.tsx";
export type {
  NoticePanelAction,
  NoticePanelProps,
  NoticeQueue,
  NoticeScope,
  NoticeSlot,
  NoticeSwap,
  NoticeTier,
  QueuedNotice,
} from "./NoticePanel.tsx";

export { Details } from "./Details.tsx";
export { HintMark } from "./HintMark.tsx";
export type { HintMarkProps } from "./HintMark.tsx";
export { Coach, placeCoach } from "./Coach.tsx";
export type { CoachProps } from "./Coach.tsx";
export { HoverCard } from "./HoverCard.tsx";
export type { HoverCardProps } from "./HoverCard.tsx";
export type { DetailsProps } from "./Details.tsx";
export { PageFault, FaultView, faultDetails } from "./PageFault.tsx";
export type { FaultViewProps, PageFaultProps } from "./PageFault.tsx";

export { Confirm } from "./Confirm.tsx";
export type { ConfirmProps } from "./Confirm.tsx";
export { FormDialog, dismissFormDialogs, formDialogOpen } from "./FormDialog.tsx";
export type { FormDialogProps } from "./FormDialog.tsx";
export { FeedbackDialog } from "./FeedbackDialog.tsx";
export type { FeedbackDialogProps } from "./FeedbackDialog.tsx";

export { BUSY_DELAY_MS, Spinner, SWEEP, useBusyShown } from "./Spinner.tsx";
export type { SpinnerProps } from "./Spinner.tsx";
export { RefreshSpin } from "./RefreshSpin.tsx";
export type { RefreshSpinProps } from "./RefreshSpin.tsx";
export { BusySlot, BusyToast } from "./BusySlot.tsx";
export { UpdateKey } from "./UpdateKey.tsx";
export type { UpdateKeyPhase, UpdateKeyProps } from "./UpdateKey.tsx";
export type { BusyMode, BusySlotProps, FallbackFocus } from "./BusySlot.tsx";

// ---- 选择 ----
export { Switch, Checkbox, Indicator } from "./Switch.tsx";
export type { SwitchProps, SwitchSize, CheckboxProps, IndicatorProps } from "./Switch.tsx";
export { CheckMark, CheckRow, RadioMark, RadioRow } from "./CheckRow.tsx";
export type { CheckRowProps, RadioRowProps } from "./CheckRow.tsx";
export { Tabs } from "./Tabs.tsx";
export type { TabItem, TabsProps } from "./Tabs.tsx";
export { Chip } from "./Chip.tsx";
export type { ChipProps } from "./Chip.tsx";
export { MenuChip, SlotChip } from "./SlotChip.tsx";
export type { MenuChipProps, SlotChipProps } from "./SlotChip.tsx";
export { ModelChip } from "./ModelChip.tsx";
export type { ModelChipProps, ModelChipTone } from "./ModelChip.tsx";
export { Menu, MenuItem, MenuSeparator } from "./Menu.tsx";
export type { MenuItemKind, MenuItemProps, MenuProps } from "./Menu.tsx";

// ---- 输入 ----
export { TextField } from "./TextField.tsx";
export type { TextFieldProps } from "./TextField.tsx";

// ---- 容器与层 ----
export { PageHead, PageTitle, PageHeadActions } from "./PageHead.tsx";
export type { PageHeadProps } from "./PageHead.tsx";
export { PushedPage, usePushedPage, holdInert } from "./PushedPage.tsx";
export type { PushedPageProps, PushedPageState } from "./PushedPage.tsx";
export { Section } from "./Section.tsx";
export type { SectionProps } from "./Section.tsx";
export { SectionLabel } from "./SectionLabel.tsx";
export type { SectionLabelProps } from "./SectionLabel.tsx";
export { ChipRow } from "./ChipRow.tsx";
export type { ChipRowProps } from "./ChipRow.tsx";
export { ListRow } from "./ListRow.tsx";
export type { ListRowProps } from "./ListRow.tsx";
export { Drawer, DrawerHandle } from "./Drawer.tsx";
export { SentenceKey } from "./SentenceKey.tsx";
export type { SentenceKeyProps } from "./SentenceKey.tsx";
export { DiffTable } from "./DiffTable.tsx";
export type { DiffTableProps, DiffTableRow } from "./DiffTable.tsx";
export type { DrawerInset, DrawerProps, DrawerHandleProps } from "./Drawer.tsx";
export { FloatingLayer, Veil } from "./FloatingLayer.tsx";
export { FadeViewport, useEdgeFades, edgeFades } from "./EdgeFade.tsx";
export type { EdgeFade } from "./EdgeFade.tsx";
export { Empty } from "./Empty.tsx";
export type { EmptyAction, EmptyArt, EmptyProps } from "./Empty.tsx";
export { Note } from "./Note.tsx";
export { RiskNote } from "./RiskNote.tsx";
export type { NoteProps } from "./Note.tsx";

// ---- 状态记号 ----
export { StateDot, DOT_LABEL } from "./StateDot.tsx";
export type { Dot, StateDotProps } from "./StateDot.tsx";
export { StateDotButton } from "./StateDotButton.tsx";
export type { StateDotButtonProps } from "./StateDotButton.tsx";
export { Tag } from "./Tag.tsx";
export type { TagProps } from "./Tag.tsx";
export { UsageFace, FACE_LABEL } from "./UsageFace.tsx";
export type { UsageFaceProps, UsageFaceSize } from "./UsageFace.tsx";

// ---- 图标与排版原语 ----
export {
  IconAll,
  IconArrowLeft,
  IconRefresh,
  IconRefreshSpin,
  IconFolderGit,
  IconKeyCommitted,
  IconKeyLocal,
  IconTriangleAlert,
  IconCannot,
  IconChevronDown,
  IconClose,
  IconDash,
  IconDownload,
  IconEdit,
  IconEye,
  IconGrip,
  IconImage,
  IconLeave,
  IconLock,
  IconPlus,
  IconSearch,
  IconSettings,
  IconSort,
  IconSortArrow,
  IconTick,
  IconTrash,
  IconUpgrade,
  // Lucide（2026-10-09 #397）
  ColumnBadgeIcon,
  IconBot,
  IconFileCog,
  IconFolderCog,
  IconGauge,
  IconMonitor,
  IconMoon,
  IconPlug,
  IconSun,
  IconZap,
} from "./icons.tsx";
export type { ColumnBadge, IconProps, MarkProps } from "./icons.tsx";
export { AgentIcon, agentInitial, hasAgentIcon } from "./AgentIcon.tsx";
export type { AgentIconProps } from "./AgentIcon.tsx";
export { Mono } from "./Mono.tsx";
export type { MonoProps } from "./Mono.tsx";

export { motionMs } from "./motion.ts";
export { joinFrames, playJoin } from "./join.ts";
export type { JoinBox, JoinFrame } from "./join.ts";
