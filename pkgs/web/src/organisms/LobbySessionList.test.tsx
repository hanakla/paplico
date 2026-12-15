import { render, screen } from "@testing-library/react";
import { setLanguage } from "@/hooks/useAppConfig";
import { type LobbySession, useLobbySessions } from "@/hooks/useDeviceLobby";
import { LobbySessionList } from "@/organisms/LobbySessionList";

vi.mock("@/hooks/useDeviceLobby", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@/hooks/useDeviceLobby")>();
	return {
		...actual,
		useLobbySessions: vi.fn(),
	};
});

describe("LobbySessionList", () => {
	beforeEach(() => {
		setLanguage("ja");
		vi.mocked(useLobbySessions).mockReset();
	});

	it("should display the host's open document name for room and companion sessions", () => {
		const sessions: LobbySession[] = [
			{
				deviceId: "dev-1",
				deviceName: "Mac (Chrome)",
				documentName: "character_sketch",
				kind: "room",
			},
			{
				deviceId: "dev-1",
				deviceName: "Mac (Chrome)",
				documentName: "character_sketch",
				kind: "companion",
			},
		];
		vi.mocked(useLobbySessions).mockReturnValue(sessions);

		render(
			<LobbySessionList kinds={["room", "companion"]} onConnect={vi.fn()} />,
		);

		expect(screen.getAllByText("character_sketch")).toHaveLength(2);
		expect(screen.getByText("キャンバスを開いています")).toBeTruthy();
		expect(screen.getByText("コンパニオンを待っています")).toBeTruthy();
	});

	it("should fall back to default labels when a host did not send a document name", () => {
		const sessions: LobbySession[] = [
			{
				deviceId: "dev-2",
				deviceName: "iPad (Safari)",
				kind: "room",
			},
			{
				deviceId: "dev-2",
				deviceName: "iPad (Safari)",
				kind: "companion",
			},
		];
		vi.mocked(useLobbySessions).mockReturnValue(sessions);

		render(
			<LobbySessionList kinds={["room", "companion"]} onConnect={vi.fn()} />,
		);

		expect(screen.getByText("キャンバスを開いています")).toBeTruthy();
		expect(screen.getByText("コンパニオンを待っています")).toBeTruthy();
	});
});
