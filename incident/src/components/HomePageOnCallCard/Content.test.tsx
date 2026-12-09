/// <reference types="@testing-library/jest-dom" />
import { screen } from "@testing-library/react";
import { renderInTestApp, TestApiProvider } from "@backstage/test-utils";
import { vi } from "vitest";

vi.mock("../../hooks/useIncidentRequest", () => ({
  useIdentity: vi.fn(),
}));

// Mocked by default, but the real hooks are kept so a test can run the card
// against a mocked incident.io API.
vi.mock("../../hooks/useOnCallRequest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../hooks/useOnCallRequest")>();
  return {
    ...actual,
    useAllEscalationPaths: vi.fn(),
    useAllSchedules: vi.fn(),
  };
});

vi.mock("@backstage/core-components", () => ({
  Progress: () => <div data-testid="progress" />,
}));

import { useIdentity } from "../../hooks/useIncidentRequest";
import { useAllEscalationPaths, useAllSchedules } from "../../hooks/useOnCallRequest";
import { Incident, IncidentApiRef } from "../../api/client";
import { Content } from "./Content";

const mockIdentityLoaded = {
  value: { identity: { dashboard_url: "https://app.incident.io" } },
  loading: false,
  error: undefined,
};

beforeEach(() => {
  (useIdentity as ReturnType<typeof vi.fn>).mockReturnValue(mockIdentityLoaded);
});

describe("HomePageOnCallCard Content", () => {
  it("should show a loading indicator while fetching", async () => {
    (useAllEscalationPaths as ReturnType<typeof vi.fn>).mockReturnValue({
      value: undefined,
      loading: true,
      error: undefined,
    });
    (useAllSchedules as ReturnType<typeof vi.fn>).mockReturnValue({
      value: undefined,
      loading: true,
      error: undefined,
    });

    await renderInTestApp(<Content />);

    expect(screen.getByTestId("progress")).toBeInTheDocument();
  });

  it("should show empty states when there are no EPs or schedules", async () => {
    (useAllEscalationPaths as ReturnType<typeof vi.fn>).mockReturnValue({
      value: [],
      loading: false,
      error: undefined,
    });
    (useAllSchedules as ReturnType<typeof vi.fn>).mockReturnValue({
      value: [],
      loading: false,
      error: undefined,
    });

    await renderInTestApp(<Content />);

    expect(screen.getByText(/No escalation paths/i)).toBeInTheDocument();
    expect(screen.getByText(/No schedules/i)).toBeInTheDocument();
  });

  it("should render EP and schedule names when data is loaded", async () => {
    (useAllEscalationPaths as ReturnType<typeof vi.fn>).mockReturnValue({
      value: [
        { id: "ep-1", name: "Primary EP" },
        { id: "ep-2", name: "Secondary EP" },
      ],
      loading: false,
      error: undefined,
    });
    (useAllSchedules as ReturnType<typeof vi.fn>).mockReturnValue({
      value: [{ id: "sched-1", name: "Primary Schedule" }],
      loading: false,
      error: undefined,
    });

    await renderInTestApp(<Content />);

    expect(screen.getByText("Primary EP")).toBeInTheDocument();
    expect(screen.getByText("Secondary EP")).toBeInTheDocument();
    expect(screen.getByText("Primary Schedule")).toBeInTheDocument();
  });

  describe("against the V3 escalation paths API", () => {
    const setupRealHooks = async () => {
      const actual = await vi.importActual<typeof import("../../hooks/useOnCallRequest")>(
        "../../hooks/useOnCallRequest",
      );
      (useAllEscalationPaths as ReturnType<typeof vi.fn>).mockReset().mockImplementation(actual.useAllEscalationPaths);
      (useAllSchedules as ReturnType<typeof vi.fn>).mockReset().mockImplementation(actual.useAllSchedules);
    };

    const renderWithApi = (request: ReturnType<typeof vi.fn>) =>
      renderInTestApp(
        <TestApiProvider apis={[[IncidentApiRef, { request: request as unknown as Incident["request"] }]]}>
          <Content />
        </TestApiProvider>,
      );

    it("lists escalation paths from every page, including one that branches on urgency", async () => {
      await setupRealHooks();
      const page1 = Array.from({ length: 25 }, (_, i) => ({ id: `ep-${i}`, name: `Path ${i}`, kind: "standalone", team_ids: [], path: [] }));
      const urgencyPath = {
        id: "ep-urgency",
        name: "Urgency branching EP",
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
                  param_bindings: [{ array_value: [{ literal: "high" }] }],
                },
              ],
              then_path: [{ id: "n1", type: "level", level: { targets: [{ type: "user", id: "u-1", interruption_level: "high" }] } }],
              else_path: [{ id: "n2", type: "level", level: { targets: [{ type: "user", id: "u-1", interruption_level: "low" }] } }],
            },
          },
        ],
      };
      const request = vi.fn(async ({ path }: { path: string }) => {
        if (path === "/v3/escalation_paths?page_size=25") {
          return { escalation_paths: page1, pagination_meta: { page_size: 25, after: "ep-24" } };
        }
        if (path === "/v3/escalation_paths?page_size=25&after=ep-24") {
          return { escalation_paths: [urgencyPath], pagination_meta: { page_size: 25 } };
        }
        if (path === "/v2/schedules") {
          return { schedules: [{ id: "sched-1", name: "Primary Schedule" }] };
        }
        throw new Error(`unexpected request: ${path}`);
      });

      await renderWithApi(request);

      expect(await screen.findByText("Urgency branching EP")).toBeInTheDocument();
      expect(screen.getByText("Path 0")).toBeInTheDocument();
      expect(screen.getByText("Path 24")).toBeInTheDocument();
      expect(screen.queryByText(/No escalation paths/i)).not.toBeInTheDocument();
      expect(screen.getByText("Primary Schedule")).toBeInTheDocument();
      expect(request.mock.calls.map(c => c[0].path).filter(p => p.includes("escalation_paths"))).toEqual([
        "/v3/escalation_paths?page_size=25",
        "/v3/escalation_paths?page_size=25&after=ep-24",
      ]);
    });

    it("shows an error if a later page fails, rather than a cut-off list", async () => {
      await setupRealHooks();
      const request = vi.fn(async ({ path }: { path: string }) => {
        if (path === "/v3/escalation_paths?page_size=25") {
          return { escalation_paths: [{ id: "ep-1", name: "First EP" }], pagination_meta: { page_size: 25, after: "ep-1" } };
        }
        if (path.startsWith("/v3/escalation_paths")) throw new Error("page two failed");
        return { schedules: [] };
      });

      await renderWithApi(request);

      expect(await screen.findByText("page two failed")).toBeInTheDocument();
      expect(screen.queryByText("First EP")).not.toBeInTheDocument();
    });
  });
});
