import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { Dialog } from "@/components/Dialog";
import { WindowsWindowControls } from "./WindowsWindowControls";

const {
	tauriMinimizeWindow,
	tauriToggleMaximizeWindow,
	tauriCloseWindow,
	tauriSubscribeWindowMaximized,
} = vi.hoisted(() => ({
	tauriMinimizeWindow: vi.fn(),
	tauriToggleMaximizeWindow: vi.fn(),
	tauriCloseWindow: vi.fn(),
	tauriSubscribeWindowMaximized: vi.fn(),
}));

vi.mock("@/utils/platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/utils/platform")>()),
	IS_TAURI_ENV: true,
}));
vi.mock("@/infra/windowControls.tauri", () => ({
	tauriMinimizeWindow,
	tauriToggleMaximizeWindow,
	tauriCloseWindow,
	tauriSubscribeWindowMaximized,
}));

describe("WindowsWindowControls", () => {
	beforeEach(() => {
		vi.spyOn(navigator, "userAgent", "get").mockReturnValue("PaplicoDesktop");
		vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
		tauriMinimizeWindow.mockReset().mockResolvedValue(undefined);
		tauriToggleMaximizeWindow.mockReset().mockResolvedValue(undefined);
		tauriCloseWindow.mockReset().mockResolvedValue(undefined);
		tauriSubscribeWindowMaximized.mockReset().mockReturnValue(vi.fn());
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("invokes minimize, toggleMaximize, and close when clicked", async () => {
		render(<WindowsWindowControls />);

		fireEvent.click(screen.getByRole("button", { name: "Minimize" }));
		fireEvent.click(screen.getByRole("button", { name: "Maximize" }));
		fireEvent.click(screen.getByRole("button", { name: "Close" }));

		await waitFor(() => {
			expect(tauriMinimizeWindow).toHaveBeenCalledOnce();
			expect(tauriToggleMaximizeWindow).toHaveBeenCalledOnce();
			expect(tauriCloseWindow).toHaveBeenCalledOnce();
		});
	});

	it("updates the maximize button label when the window maximizes", async () => {
		let onChange: ((maximized: boolean) => void) | undefined;
		tauriSubscribeWindowMaximized.mockImplementation(
			(cb: (maximized: boolean) => void) => {
				onChange = cb;
				cb(false);
				return vi.fn();
			},
		);

		render(<WindowsWindowControls />);
		expect(screen.getByRole("button", { name: "Maximize" })).toBeTruthy();

		act(() => {
			onChange?.(true);
		});

		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Restore" })).toBeTruthy(),
		);
	});

	it("remains clickable and does not dismiss an open modal Dialog", async () => {
		const onOpenChange = vi.fn();
		render(
			<>
				<WindowsWindowControls />
				<Dialog.Root open onOpenChange={onOpenChange}>
					<Dialog.Content>
						<Dialog.Title>Settings</Dialog.Title>
					</Dialog.Content>
				</Dialog.Root>
			</>,
		);

		const closeButton = screen.getByRole("button", {
			name: "Close",
			hidden: true,
		});
		fireEvent.pointerDown(closeButton);
		fireEvent.mouseDown(closeButton);
		fireEvent.click(closeButton);

		await waitFor(() => expect(tauriCloseWindow).toHaveBeenCalledOnce());
		expect(onOpenChange).not.toHaveBeenCalled();
	});
});
