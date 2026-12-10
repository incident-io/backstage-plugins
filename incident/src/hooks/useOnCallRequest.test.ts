import { renderHook, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import {
  collectSlackChannelIds,
  EscalationPathNode,
  useAllEscalationPaths,
  useAllSchedules,
  useEscalationPath,
  useOnCallData,
} from "./useOnCallRequest";

vi.mock("@backstage/core-plugin-api", () => ({
  useApi: vi.fn(),
  createApiRef: vi.fn(),
  configApiRef: {},
}));

import { useApi } from "@backstage/core-plugin-api";

describe("useAllEscalationPaths", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads escalation paths through V3", async () => {
    const mockRequest = vi.fn().mockResolvedValue({
      escalation_paths: [
        { id: "ep-1", name: "Primary EP" },
        { id: "ep-2", name: "Secondary EP" },
      ],
      pagination_meta: { page_size: 25 },
    });
    (useApi as ReturnType<typeof vi.fn>).mockReturnValue({ request: mockRequest });

    const { result } = renderHook(() => useAllEscalationPaths([]));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.value).toEqual([
      { id: "ep-1", name: "Primary EP" },
      { id: "ep-2", name: "Secondary EP" },
    ]);
    expect(result.current.error).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledWith({ path: "/v3/escalation_paths?page_size=25" });
  });

  it("follows the after cursor until it is empty, so the list is not cut off at one page", async () => {
    const page1 = Array.from({ length: 25 }, (_, i) => ({ id: `ep-${i}`, name: `EP ${i}` }));
    const page2 = Array.from({ length: 25 }, (_, i) => ({ id: `ep-${25 + i}`, name: `EP ${25 + i}` }));
    const page3 = [{ id: "ep-urgency", name: "Urgency EP" }];
    const mockRequest = vi.fn()
      .mockResolvedValueOnce({ escalation_paths: page1, pagination_meta: { page_size: 25, after: "ep-24" } })
      .mockResolvedValueOnce({ escalation_paths: page2, pagination_meta: { page_size: 25, after: "ep-49" } })
      .mockResolvedValueOnce({ escalation_paths: page3, pagination_meta: { page_size: 25, after: "" } });
    (useApi as ReturnType<typeof vi.fn>).mockReturnValue({ request: mockRequest });

    const { result } = renderHook(() => useAllEscalationPaths([]));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBeUndefined();
    expect(result.current.value).toHaveLength(51);
    expect(result.current.value).toEqual([...page1, ...page2, ...page3]);
    expect(mockRequest.mock.calls.map(c => c[0].path)).toEqual([
      "/v3/escalation_paths?page_size=25",
      "/v3/escalation_paths?page_size=25&after=ep-24",
      "/v3/escalation_paths?page_size=25&after=ep-49",
    ]);
  });

  it("stops if the API returns a cursor it has already returned", async () => {
    const mockRequest = vi.fn()
      .mockResolvedValueOnce({ escalation_paths: [{ id: "ep-1", name: "A" }], pagination_meta: { page_size: 25, after: "ep-1" } })
      .mockResolvedValue({ escalation_paths: [{ id: "ep-2", name: "B" }], pagination_meta: { page_size: 25, after: "ep-1" } });
    (useApi as ReturnType<typeof vi.fn>).mockReturnValue({ request: mockRequest });

    const { result } = renderHook(() => useAllEscalationPaths([]));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(mockRequest).toHaveBeenCalledTimes(2);
    expect(result.current.value?.map(ep => ep.id)).toEqual(["ep-1", "ep-2"]);
  });
});

// A V3 path that branches on escalation urgency, with a Slack channel on each branch.
const urgencyBranchingPath = {
  id: "ep-urgency",
  name: "Urgency EP",
  kind: "standalone",
  team_ids: [],
  path: [
    {
      id: "node-if",
      type: "if_else",
      if_else: {
        conditions: [
          {
            subject: { label: "Escalation → Urgency", reference: "escalation.urgency" },
            operation: { label: "is one of", value: "one_of" },
            param_bindings: [{ array_value: [{ literal: "01JXURGENCYHIGH0000000000" }] }],
          },
        ],
        then_path: [
          {
            id: "node-high",
            type: "level",
            level: {
              targets: [
                { type: "schedule", id: "sched-1", interruption_level: "high" },
                { type: "slack_channel", id: "C-HIGH", interruption_level: "high" },
              ],
              time_to_ack_seconds: 300,
            },
          },
        ],
        else_path: [
          {
            id: "node-low",
            type: "notify_channel",
            notify_channel: {
              targets: [{ type: "slack_channel", id: "C-LOW", interruption_level: "low" }],
              time_to_ack_seconds: 600,
            },
          },
        ],
      },
    },
  ],
};

describe("collectSlackChannelIds", () => {
  it("collects Slack channels from both branches of an urgency condition", () => {
    expect(collectSlackChannelIds(urgencyBranchingPath.path as EscalationPathNode[])).toEqual(["C-HIGH", "C-LOW"]);
  });

  it("deduplicates channels and ignores other target types", () => {
    const nodes = [
      {
        id: "a",
        type: "level",
        level: {
          targets: [
            { type: "slack_channel", id: "C-1", interruption_level: "high" },
            { type: "msteams_channel", id: "T-1", interruption_level: "high" },
            { type: "user", id: "U-1", interruption_level: "low" },
          ],
        },
      },
      { id: "b", type: "notify_channel", notify_channel: { targets: [{ type: "slack_channel", id: "C-1", interruption_level: "low" }] } },
      { id: "c", type: "delay", delay: { delay_seconds: 60 } },
    ] as EscalationPathNode[];
    expect(collectSlackChannelIds(nodes)).toEqual(["C-1"]);
  });
});

describe("useEscalationPath", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns null without calling the API when there is no ID", async () => {
    const mockRequest = vi.fn();
    (useApi as ReturnType<typeof vi.fn>).mockReturnValue({ request: mockRequest });

    const { result } = renderHook(() => useEscalationPath(null, []));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.value).toBeNull();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it("reads a path that branches on urgency through V3, and names the Slack channels on both branches", async () => {
    const mockRequest = vi.fn()
      .mockResolvedValueOnce({ escalation_path: urgencyBranchingPath })
      .mockResolvedValueOnce({ catalog_types: [{ id: "type-slack", type_name: "SlackChannel" }] })
      .mockResolvedValueOnce({
        catalog_entries: [
          { name: "#oncall-high", aliases: ["C-HIGH"] },
          { name: "#oncall-low", aliases: ["C-LOW"] },
        ],
      });
    (useApi as ReturnType<typeof vi.fn>).mockReturnValue({ request: mockRequest });

    const { result } = renderHook(() => useEscalationPath("ep-urgency", []));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBeUndefined();
    expect(mockRequest.mock.calls[0][0]).toEqual({ path: "/v3/escalation_paths/ep-urgency" });
    expect(result.current.value?.ep).toEqual(urgencyBranchingPath);
    expect(result.current.value?.channelNames).toEqual({ "C-HIGH": "#oncall-high", "C-LOW": "#oncall-low" });
  });

  it("does not look up Slack channels for a templated path with no nodes", async () => {
    const mockRequest = vi.fn().mockResolvedValueOnce({
      escalation_path: { id: "ep-t", name: "Templated EP", kind: "templated", template_id: "tpl-1", team_ids: [], path: [] },
    });
    (useApi as ReturnType<typeof vi.fn>).mockReturnValue({ request: mockRequest });

    const { result } = renderHook(() => useEscalationPath("ep-t", []));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(1);
    expect(result.current.value?.channelNames).toEqual({});
  });
});

describe("useAllSchedules", () => {
  it("should return all schedules from the API", async () => {
    const mockResponse = {
      schedules: [
        { id: "sched-1", name: "Primary Schedule" },
        { id: "sched-2", name: "Secondary Schedule" },
      ],
    };
    (useApi as ReturnType<typeof vi.fn>).mockReturnValue({
      request: vi.fn().mockResolvedValue(mockResponse),
    });

    const { result } = renderHook(() => useAllSchedules([]));

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.value).toEqual(mockResponse.schedules);
    expect(result.current.error).toBeUndefined();
  });
});

describe("useOnCallData", () => {
  const setupApiMock = (
    attributes: object[],
    attributeValues: Record<string, unknown>,
  ) => {
    const mockRequest = vi.fn()
      .mockResolvedValueOnce({
        catalog_type: { schema: { attributes } },
      })
      .mockResolvedValueOnce({
        catalog_entries: [{ id: "entry-1" }],
      })
      .mockResolvedValueOnce({
        catalog_entry: { attribute_values: attributeValues },
      });

    (useApi as ReturnType<typeof vi.fn>).mockReturnValue({
      request: mockRequest,
      getString: vi.fn().mockReturnValue("catalog-type-123"),
    });

    return mockRequest;
  };

  beforeEach(() => vi.clearAllMocks());

  it("populates currentlyOnCall from the expanded entry when a path attribute ends in currently_on_call", async () => {
    const onCallPerson = { label: "Alice", literal: "user-1" };
    setupApiMock(
      [
        { id: "attr-ep", type: "EscalationPath" },
        { id: "attr-sched", type: "Schedule" },
        { id: "attr-oncall", type: "User", path: [{ attribute_id: "sched" }, { attribute_id: "currently_on_call" }] },
      ],
      {
        "attr-ep": { value: { label: "Primary EP", literal: "ep-1" } },
        "attr-sched": { value: { label: "Primary Schedule", literal: "sched-1" } },
        "attr-oncall": { array_value: [onCallPerson] },
      },
    );

    const { result } = renderHook(() => useOnCallData("default/core-server", []));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.value?.currentlyOnCall).toEqual([onCallPerson]);
    expect(result.current.error).toBeUndefined();
  });

  it("defaults currentlyOnCall to [] when no schema attribute path ends in currently_on_call", async () => {
    setupApiMock(
      [
        { id: "attr-ep", type: "EscalationPath" },
        { id: "attr-sched", type: "Schedule" },
      ],
      {
        "attr-ep": { value: { label: "Primary EP", literal: "ep-1" } },
        "attr-sched": { value: { label: "Primary Schedule", literal: "sched-1" } },
      },
    );

    const { result } = renderHook(() => useOnCallData("default/core-server", []));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.value?.currentlyOnCall).toEqual([]);
    expect(result.current.error).toBeUndefined();
  });

  it("defaults currentlyOnCall to [] when the currently_on_call attribute has no array_value", async () => {
    setupApiMock(
      [
        { id: "attr-ep", type: "EscalationPath" },
        { id: "attr-oncall", type: "User", path: [{ attribute_id: "currently_on_call" }] },
      ],
      {
        "attr-ep": { value: { label: "Primary EP", literal: "ep-1" } },
        "attr-oncall": { value: null },
      },
    );

    const { result } = renderHook(() => useOnCallData("default/core-server", []));
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.value?.currentlyOnCall).toEqual([]);
    expect(result.current.error).toBeUndefined();
  });
});
