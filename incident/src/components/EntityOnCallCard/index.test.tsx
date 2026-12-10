/// <reference types="@testing-library/jest-dom" />
import { fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";

vi.mock("@backstage/core-plugin-api", () => ({
  useApi: vi.fn(),
  createApiRef: vi.fn(),
}));

vi.mock("@backstage/plugin-catalog-react", () => ({
  useEntity: vi.fn(),
}));

vi.mock("../../hooks/useIncidentRequest", () => ({
  useIdentity: vi.fn(),
}));

// Mocked by default, but the real hooks are kept so a test can run the card
// against a mocked incident.io API.
vi.mock("../../hooks/useOnCallRequest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../hooks/useOnCallRequest")>();
  return {
    ...actual,
    useOnCallData: vi.fn(),
    useSchedule: vi.fn(),
    useEscalationPath: vi.fn(),
  };
});

vi.mock("@backstage/core-components", () => ({
  Progress: () => <div data-testid="progress" />,
}));

import { useApi } from "@backstage/core-plugin-api";
import { useEntity } from "@backstage/plugin-catalog-react";
import { useIdentity } from "../../hooks/useIncidentRequest";
import { useOnCallData, useSchedule, useEscalationPath } from "../../hooks/useOnCallRequest";
import { EntityOnCallCard } from "./index";

const mockEntity = {
  metadata: { name: "core-server", namespace: "default" },
};

const mockIdentityLoaded = {
  value: { identity: { dashboard_url: "https://app.incident.io" } },
  loading: false,
  error: undefined,
};

beforeEach(() => {
  (useEntity as ReturnType<typeof vi.fn>).mockReturnValue({ entity: mockEntity });
  (useIdentity as ReturnType<typeof vi.fn>).mockReturnValue(mockIdentityLoaded);
  (useSchedule as ReturnType<typeof vi.fn>).mockReturnValue({ value: null, loading: false, error: undefined });
  (useEscalationPath as ReturnType<typeof vi.fn>).mockReturnValue({ value: null, loading: false, error: undefined });
});

describe("EntityOnCallCard", () => {
  it("should show a loading indicator while fetching", () => {
    (useOnCallData as ReturnType<typeof vi.fn>).mockReturnValue({
      value: undefined,
      loading: true,
      error: undefined,
    });

    render(<EntityOnCallCard />);

    expect(screen.getByTestId("progress")).toBeInTheDocument();
  });

  it("should show error alerts when EP and schedule fields are missing", () => {
    (useOnCallData as ReturnType<typeof vi.fn>).mockReturnValue({
      value: {
        escalationPath: null,
        schedule: null,
        escalationPathStatus: "no_field",
        scheduleStatus: "no_field",
      },
      loading: false,
      error: undefined,
    });

    render(<EntityOnCallCard />);

    expect(screen.getByText(/No escalation path field on this catalog type/i)).toBeInTheDocument();
    expect(screen.getByText(/No schedule field on this catalog type/i)).toBeInTheDocument();
  });

  it("should show warning alerts when EP and schedule fields are empty", () => {
    (useOnCallData as ReturnType<typeof vi.fn>).mockReturnValue({
      value: {
        escalationPath: null,
        schedule: null,
        escalationPathStatus: "empty",
        scheduleStatus: "empty",
      },
      loading: false,
      error: undefined,
    });

    render(<EntityOnCallCard />);

    expect(screen.getByText(/Escalation path field is empty for this component/i)).toBeInTheDocument();
    expect(screen.getByText(/Schedule field is empty for this component/i)).toBeInTheDocument();
  });

  it("should show escalation path and schedule names when loaded", () => {
    (useOnCallData as ReturnType<typeof vi.fn>).mockReturnValue({
      value: {
        escalationPath: { label: "Primary EP", literal: "ep-1" },
        schedule: { label: "Primary Schedule", literal: "sched-1" },
        escalationPathStatus: "ok",
        scheduleStatus: "ok",
      },
      loading: false,
      error: undefined,
    });
    (useEscalationPath as ReturnType<typeof vi.fn>).mockReturnValue({
      value: {
        ep: { id: "ep-1", name: "Primary EP", path: [], current_responders: [] },
        channelNames: {},
      },
      loading: false,
      error: undefined,
    });
    (useSchedule as ReturnType<typeof vi.fn>).mockReturnValue({
      value: {
        id: "sched-1",
        name: "Primary Schedule",
        current_shifts: [],
        config: { rotations: [] },
      },
      loading: false,
      error: undefined,
    });

    render(<EntityOnCallCard />);

    expect(screen.getByText("Primary EP")).toBeInTheDocument();
    expect(screen.getByText("Primary Schedule")).toBeInTheDocument();
  });

  describe("with a V3 escalation path", () => {
    const onCallData = {
      value: {
        escalationPath: { label: "Urgency EP", literal: "ep-urgency" },
        schedule: { label: "Primary Schedule", literal: "sched-1" },
        escalationPathStatus: "ok",
        scheduleStatus: "ok",
      },
      loading: false,
      error: undefined,
    };

    const useRealEscalationPathHook = async (request: ReturnType<typeof vi.fn>) => {
      const actual = await vi.importActual<typeof import("../../hooks/useOnCallRequest")>(
        "../../hooks/useOnCallRequest",
      );
      (useApi as ReturnType<typeof vi.fn>).mockReturnValue({ request });
      (useEscalationPath as ReturnType<typeof vi.fn>).mockReset().mockImplementation(actual.useEscalationPath);
      (useOnCallData as ReturnType<typeof vi.fn>).mockReturnValue(onCallData);
      (useSchedule as ReturnType<typeof vi.fn>).mockReturnValue({
        value: { id: "sched-1", name: "Primary Schedule", current_shifts: [], config: { rotations: [] } },
        loading: false,
        error: undefined,
      });
    };

    it("renders both branches of a path that branches on urgency", async () => {
      const urgencyPath = {
        id: "ep-urgency",
        name: "Urgency EP",
        kind: "standalone",
        team_ids: [],
        current_responders: [{ id: "u-1", name: "Alice" }],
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
                { id: "node-repeat", type: "repeat", repeat: { to_node: "node-high", repeat_times: 2 } },
              ],
              else_path: [
                { id: "node-wait", type: "delay", delay: { delay_seconds: 900 } },
                {
                  id: "node-low",
                  type: "notify_channel",
                  notify_channel: {
                    targets: [{ type: "slack_channel", id: "C-LOW", interruption_level: "low" }],
                    time_to_ack_seconds: 600,
                  },
                },
                { id: "node-handover", type: "escalation_path", escalation_path: { escalation_path_id: "ep-other" } },
              ],
            },
          },
        ],
      };
      const request = vi.fn(async ({ path }: { path: string }) => {
        if (path === "/v3/escalation_paths/ep-urgency") return { escalation_path: urgencyPath };
        if (path === "/v3/catalog_types") return { catalog_types: [{ id: "type-slack", type_name: "SlackChannel" }] };
        if (path.startsWith("/v3/catalog_entries?catalog_type_id=type-slack")) {
          return {
            catalog_entries: [
              { name: "#oncall-high", aliases: ["C-HIGH"] },
              { name: "#oncall-low", aliases: ["C-LOW"] },
            ],
          };
        }
        throw new Error(`unexpected request: ${path}`);
      });
      await useRealEscalationPathHook(request);

      render(<EntityOnCallCard />);

      expect(await screen.findByText("Urgency EP")).toBeInTheDocument();
      fireEvent.click(screen.getByText(/Show path/));

      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(request).toHaveBeenCalledWith({ path: "/v3/escalation_paths/ep-urgency" });
      expect(screen.getByText("Alice")).toBeInTheDocument();
      expect(screen.getByText("If Urgency is one of the chosen values:")).toBeInTheDocument();
      expect(screen.queryByText(/01JXURGENCYHIGH/)).not.toBeInTheDocument();
      expect(screen.getByText("└ Page: Primary Schedule, #oncall-high")).toBeInTheDocument();
      expect(screen.getByText("└ Retry 2x from start")).toBeInTheDocument();
      expect(screen.getByText("Otherwise:")).toBeInTheDocument();
      expect(screen.getByText("└ Wait 15 min")).toBeInTheDocument();
      expect(screen.getByText("└ Notify: #oncall-low (low urgency)")).toBeInTheDocument();
      expect(screen.getByText("└ Hand over to another escalation path")).toBeInTheDocument();
    });

    it("explains that a templated path takes its steps from its template", async () => {
      const request = vi.fn(async () => ({
        escalation_path: { id: "ep-urgency", name: "Templated EP", kind: "templated", template_id: "tpl-1", team_ids: [], path: [] },
      }));
      await useRealEscalationPathHook(request);

      render(<EntityOnCallCard />);

      expect(await screen.findByText("Templated EP")).toBeInTheDocument();
      expect(screen.getByText(/This path is built from a template/)).toBeInTheDocument();
      expect(request).toHaveBeenCalledTimes(1);
    });

    it("shows the API error if the escalation path cannot be read", async () => {
      const request = vi.fn(async () => {
        throw new Error("Request failed with 404 Not Found");
      });
      await useRealEscalationPathHook(request);

      render(<EntityOnCallCard />);

      expect(await screen.findByText("Request failed with 404 Not Found")).toBeInTheDocument();
    });
  });
});
