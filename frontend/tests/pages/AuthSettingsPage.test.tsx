import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { AuthSettingsPage } from "../../src/pages/AuthSettingsPage";
import { ToastProvider } from "../../src/components/ToastProvider";
import type { AdminCredentialType } from "../../src/features/auth/adminCredentials";

const credentialType: AdminCredentialType = "pin";
const signOut = vi.fn();
const platform = vi.hoisted(() => ({ current: "pi" as "pi" | "desktop" | null }));
vi.mock("../../src/app/usePlatform", () => ({ usePlatform: () => platform.current }));
vi.mock("../../src/features/storage-history/RetentionSettingsPanel", () => ({ RetentionSettingsPanel: () => null }));
vi.mock("../../src/features/storage-history/CameraRetentionSettingsPanel", () => ({ CameraRetentionSettingsPanel: () => null }));
vi.mock("../../src/features/auth/SessionSettingsPanel", () => ({ SessionSettingsPanel: () => <div>Session settings panel</div> }));
vi.mock("../../src/features/auth/hooks", () => ({
  useAuth: () => ({ user: { credentialType }, credentialType: "pin", signOut }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  platform.current = "pi";
});

it("in the desktop app, explains updating and uninstalling without the Pi update page or command", () => {
  platform.current = "desktop";
  render(<MemoryRouter><AuthSettingsPage /></MemoryRouter>, { wrapper: ToastProvider });

  expect(screen.queryByRole("button", { name: "Check for updates" })).not.toBeInTheDocument();
  expect(screen.queryByText(/uninstall\.sh/)).not.toBeInTheDocument();
  expect(screen.getByText(/Run the installer for a newer version/)).toBeInTheDocument();
  expect(screen.getByText(/Settings → Apps → Installed apps/)).toBeInTheDocument();
});

it("in the desktop app on a Mac, explains uninstalling the macOS way", () => {
  platform.current = "desktop";
  vi.stubGlobal("navigator", { ...navigator, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron/45.7.0" });
  render(<MemoryRouter><AuthSettingsPage /></MemoryRouter>, { wrapper: ToastProvider });

  expect(screen.getByText(/drag Edge Studio to Applications, replacing the old one/)).toBeInTheDocument();
  expect(screen.getByText(/Drag Edge Studio from Applications to the Bin/)).toBeInTheDocument();
  expect(screen.getByText(/~\/Library\/Application Support\/Edge Studio/)).toBeInTheDocument();
  expect(screen.queryByText(/Installed apps/)).not.toBeInTheDocument();
});

it("loads the storage inventory only after opening the storage history section", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    totalBytes: 1024,
    database: { databaseBytes: 1024, walBytes: 0, sharedMemoryBytes: 0, tableAllocationAvailable: true },
    categories: [{
      id: "minima-history",
      label: "Minima history",
      description: "Synced wallet transactions.",
      lifecycle: "Kept until manually removed.",
      recordCount: 2,
      databaseBytes: 512,
      fileCount: null,
      fileBytes: null,
    }],
  }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);

  render(<MemoryRouter><AuthSettingsPage /></MemoryRouter>, { wrapper: ToastProvider });
  expect(fetchMock).not.toHaveBeenCalled();

  await userEvent.click(screen.getByText("Storage & history"));

  expect(await screen.findByText("Managed application storage")).toBeInTheDocument();
  expect(screen.getByText("Minima history")).toBeInTheDocument();
  expect(screen.getByText("2 records · 512 B in database")).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledWith("/api/storage-history/inventory", { credentials: "include" });
});

it("shows credential and session controls after opening Security", async () => {
  render(<MemoryRouter><AuthSettingsPage /></MemoryRouter>, { wrapper: ToastProvider });
  expect(screen.queryByText("Session settings panel")).not.toBeInTheDocument();
  await userEvent.click(screen.getByText("Security"));
  expect(screen.getByText("Change PIN or password")).toBeInTheDocument();
  expect(await screen.findByText("Session settings panel")).toBeInTheDocument();
});

it("copies the selected uninstall mode and resets to the keep-data command when switched back", async () => {
  const user = userEvent.setup();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  const command = "curl -fsSL https://raw.githubusercontent.com/edge-studio-technology/edge-studio/main/uninstall.sh | sudo bash";
  render(<MemoryRouter><AuthSettingsPage /></MemoryRouter>, { wrapper: ToastProvider });

  expect(screen.getByRole("tab", { name: "Keep data" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByText(command)).toBeInTheDocument();
  await user.click(screen.getByRole("tab", { name: "Delete data" }));
  expect(screen.getByText(/Permanently delete configured data/)).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Copy to clipboard" }));
  expect(copy).toHaveBeenLastCalledWith(`${command} -s -- --delete-data`);

  await user.click(screen.getByRole("tab", { name: "Keep data" }));
  await user.click(screen.getByRole("button", { name: "Copy to clipboard" }));
  expect(copy).toHaveBeenLastCalledWith(command);
  copy.mockRestore();
});
