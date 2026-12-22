// EventApi — the typed surface FE3 calls (gateway -> event-service). All shapes
// come from @dub/types event/common/identity; FE3 never redefines them. Two
// implementations: createHttpEventApi (real, over the FE2 @dub/api-client request
// surface) and createMockEventApi (Phase0 contract stub, see mockData.ts). Both satisfy
// this interface, so screens/tests are agnostic.
import type { common, event, identity } from "@dub/types";
import type { ApiClient } from "../contracts/fe2";
import type {
  CreateActionRequest,
  ListActionsQuery,
  ListActionsResponse,
  UpdateActionRequest,
} from "./actionContracts";
import type { EventDetails, SaveEventDetailsRequest } from "./detailsContracts";
import type { EventSectionLayout, SaveEventSectionLayoutRequest } from "./sectionLayoutContracts";
import type { EventPageLayout, SaveEventPageLayoutRequest } from "./pageLayoutContracts";

export interface EventApi {
  listEvents(query: event.ListEventsQuery): Promise<event.ListEventsResponse>;
  createEvent(req: event.CreateEventRequest): Promise<event.DubEvent>;
  getEvent(id: common.EventId): Promise<event.GetEventResponse>; // include=actions
  updateEvent(id: common.EventId, req: event.UpdateEventRequest): Promise<event.DubEvent>;
  archiveEvent(id: common.EventId): Promise<void>;

  // Free-form per-event detail store ("何でも貯める").
  getEventDetails(id: common.EventId): Promise<EventDetails>;
  saveEventDetails(id: common.EventId, req: SaveEventDetailsRequest): Promise<EventDetails>;

  // Shared (event-scoped, not per-viewer) section layout: order + hidden set of the
  // detail page's sections. event:write required to save; event:read to view.
  getEventSectionLayout(id: common.EventId): Promise<EventSectionLayout>;
  saveEventSectionLayout(id: common.EventId, req: SaveEventSectionLayoutRequest): Promise<EventSectionLayout>;

  // Shared (event-scoped, not per-viewer) event-page block layout ("イベント編集"
  // free block-editor doc). event:write required to save; event:read to view.
  getEventPageLayout(id: common.EventId): Promise<EventPageLayout>;
  saveEventPageLayout(id: common.EventId, req: SaveEventPageLayoutRequest): Promise<EventPageLayout>;

  // Apps this event uses (イベント設定 > 使うアプリ). event:write to save; full replace.
  getEventApps(id: common.EventId): Promise<event.EventAppsResponse>;
  saveEventApps(id: common.EventId, req: event.SaveEventAppsRequest): Promise<event.EventAppsResponse>;

  listActions(eventId: common.EventId, query?: ListActionsQuery): Promise<ListActionsResponse>;
  createAction(eventId: common.EventId, req: CreateActionRequest): Promise<event.DubAction>;
  getAction(id: common.ActionId): Promise<event.DubAction>;
  updateAction(id: common.ActionId, req: UpdateActionRequest): Promise<event.DubAction>;
  archiveAction(id: common.ActionId): Promise<void>;

  // AI digest + Q&A (#879; server feature flag, default OFF). Shapes from @dub/types event.
  getEventDigest(id: common.EventId): Promise<event.GetEventDigestResponse>;
  runEventDigest(id: common.EventId): Promise<event.RunEventDigestResponse>;
  askEvent(id: common.EventId, req: event.AskEventRequest): Promise<event.AskEventResponse>;
  /** Header AI panel (T-1020): any screen, any member. Served by event-service (POST /api/v1/ai/ask). */
  askAssistant(req: event.AskAssistantRequest): Promise<event.AskAssistantResponse>;

  // assignee display-name batch resolution (theme2 B1; N+1 avoidance, max 50).
  getUsers(ids: readonly common.UserId[]): Promise<common.Paginated<identity.UserSummary>>;
}

// Query values are string|number|boolean|undefined on the wire (FE2 RequestInput).
type Query = Record<string, string | number | boolean | undefined>;

/**
 * Real implementation over the FE2 @dub/api-client `request` surface. The client
 * owns the /api/v1 prefix, session/refresh/retry, and DubError normalization; FE3
 * only maps the Event > Action resource paths onto it.
 */
export function createHttpEventApi(client: ApiClient): EventApi {
  return {
    listEvents: (query) =>
      client.request<event.ListEventsResponse>({ method: "GET", path: "/api/v1/events", query: query as Query }),
    createEvent: (req) =>
      client.request<event.DubEvent, event.CreateEventRequest>({ method: "POST", path: "/api/v1/events", body: req }),
    getEvent: (id) =>
      client.request<event.GetEventResponse>({
        method: "GET",
        path: `/api/v1/events/${id}`,
        query: { include: "actions" },
      }),
    updateEvent: (id, req) =>
      client.request<event.DubEvent, event.UpdateEventRequest>({
        method: "PATCH",
        path: `/api/v1/events/${id}`,
        body: req,
      }),
    archiveEvent: (id) => client.request<void>({ method: "DELETE", path: `/api/v1/events/${id}` }),
    getEventDetails: (id) =>
      client.request<EventDetails>({ method: "GET", path: `/api/v1/events/${id}/details` }),
    saveEventDetails: (id, req) =>
      client.request<EventDetails, SaveEventDetailsRequest>({
        method: "PUT",
        path: `/api/v1/events/${id}/details`,
        body: req,
      }),
    getEventSectionLayout: (id) =>
      client.request<EventSectionLayout>({ method: "GET", path: `/api/v1/events/${id}/section-layout` }),
    saveEventSectionLayout: (id, req) =>
      client.request<EventSectionLayout, SaveEventSectionLayoutRequest>({
        method: "PUT",
        path: `/api/v1/events/${id}/section-layout`,
        body: req,
      }),
    getEventApps: (id) =>
      client.request<event.EventAppsResponse>({ method: "GET", path: `/api/v1/events/${id}/apps` }),
    saveEventApps: (id, req) =>
      client.request<event.EventAppsResponse, event.SaveEventAppsRequest>({
        method: "PUT",
        path: `/api/v1/events/${id}/apps`,
        body: req,
      }),
    getEventPageLayout: (id) =>
      client.request<EventPageLayout>({ method: "GET", path: `/api/v1/events/${id}/page-layout` }),
    saveEventPageLayout: (id, req) =>
      client.request<EventPageLayout, SaveEventPageLayoutRequest>({
        method: "PUT",
        path: `/api/v1/events/${id}/page-layout`,
        body: req,
      }),
    listActions: (eventId, query) =>
      client.request<ListActionsResponse>({
        method: "GET",
        path: `/api/v1/events/${eventId}/actions`,
        query: query as Query,
      }),
    createAction: (eventId, req) =>
      client.request<event.DubAction, CreateActionRequest>({
        method: "POST",
        path: `/api/v1/events/${eventId}/actions`,
        body: req,
      }),
    getAction: (id) => client.request<event.DubAction>({ method: "GET", path: `/api/v1/actions/${id}` }),
    updateAction: (id, req) =>
      client.request<event.DubAction, UpdateActionRequest>({
        method: "PATCH",
        path: `/api/v1/actions/${id}`,
        body: req,
      }),
    archiveAction: (id) => client.request<void>({ method: "DELETE", path: `/api/v1/actions/${id}` }),
    getEventDigest: (id) =>
      client.request<event.GetEventDigestResponse>({ method: "GET", path: `/api/v1/events/${id}/digest` }),
    runEventDigest: (id) =>
      client.request<event.RunEventDigestResponse>({ method: "POST", path: `/api/v1/events/${id}/digest/run` }),
    askEvent: (id, req) =>
      client.request<event.AskEventResponse, event.AskEventRequest>({
        method: "POST",
        path: `/api/v1/events/${id}/ask`,
        body: req,
      }),
    askAssistant: (req) =>
      client.request<event.AskAssistantResponse, event.AskAssistantRequest>({
        method: "POST",
        path: "/api/v1/ai/ask",
        body: req,
      }),
    getUsers: (ids) =>
      client.request<common.Paginated<identity.UserSummary>>({
        method: "GET",
        path: "/api/v1/identity/users",
        query: { ids: ids.join(",") },
      }),
  };
}
