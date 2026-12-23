// AI の公開状態 (#879・T-1020/T-1021)。ヘッダーの AI パネル (FE2) と、イベントの「AI のまとめ」・質問欄 (FE3)
// が同じ文言を読む。止まっているときの文言はオーナー決定（M-9）：
//   使えない（機能が OFF）     → 「AI機能は使えません」
//   Mac mini が止まっている・混んでいる・メモリ不足 → 「サーバーが停止しているため使えません」
// ヘッダーの AI パネルは全員に開く（質問すると、止まっていればこの文言が返る）。
// イベント画面の質問欄（FE3）は AI_CHAT_AVAILABLE で開く（B-86・T-1288）。
export const AI_ASSISTANT_AVAILABLE = true;
export const AI_CHAT_AVAILABLE = true;
export const AI_UNAVAILABLE_MESSAGE = "AI機能は使えません";
export const AI_SERVER_STOPPED_MESSAGE = "サーバーが停止しているため使えません";
