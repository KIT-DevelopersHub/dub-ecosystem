// /events/:eventId/adrs のルート。:eventId を読み、作成の可否（event:write）を画面へ渡す。
import { useParams } from "@tanstack/react-router";
import { usePermissions } from "../../auth/AuthProvider.tsx";
import { AdrListScreen } from "./AdrListScreen.tsx";

export function AdrRoute(): JSX.Element {
  const { eventId = "" } = useParams({ strict: false }) as { eventId?: string };
  const { can } = usePermissions();
  return <AdrListScreen eventId={eventId} canCreate={can("event:write")} />;
}
