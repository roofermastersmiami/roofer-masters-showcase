import { useEffect, useState } from "react";
import { Download, Share } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    // iOS Safari's pre-standard flag for home-screen apps.
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isIosSafari(): boolean {
  if (typeof window === "undefined") return false;
  const ua = window.navigator.userAgent;
  const isIos =
    /iphone|ipad|ipod/i.test(ua) || (ua.includes("Macintosh") && "ontouchend" in document);
  // Chrome/Firefox on iOS cannot Add to Home Screen as a standalone app
  // the same way; only Safari gets the guidance.
  return isIos && /safari/i.test(ua) && !/crios|fxios|edgios/i.test(ua);
}

/**
 * "Install app" for the CRM sidebar (desktop aside and mobile drawer
 * alike). Android/Chrome hand us a beforeinstallprompt — the button
 * fires it. iOS has no such event, so on iPhone/iPad Safari the button
 * opens the Add to Home Screen steps instead. Once the CRM is running
 * installed (standalone), the button disappears.
 */
export function InstallAppButton({
  buttonClassName,
  compact = false,
}: {
  buttonClassName?: string;
  compact?: boolean;
}) {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(isStandalone);
  const [iosGuidance, setIosGuidance] = useState(false);
  const [ios] = useState(isIosSafari);

  useEffect(() => {
    const onPrompt = (event: Event) => {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferred(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (installed) return null;
  if (!deferred && !ios) return null;

  return (
    <>
      <Button
        variant="ghost"
        className={buttonClassName}
        title="Install the CRM as an app"
        onClick={() => {
          if (deferred) {
            void deferred.prompt().then(() => setDeferred(null));
          } else {
            setIosGuidance(true);
          }
        }}
      >
        <Download className="size-4" />
        {!compact && "Install app"}
      </Button>
      <Dialog open={iosGuidance} onOpenChange={setIosGuidance}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Install Roofer Masters CRM</DialogTitle>
            <DialogDescription>
              Add the CRM to your Home Screen so it opens like an app — full screen, one tap from
              your measurements and reports.
            </DialogDescription>
          </DialogHeader>
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            <li>
              Tap the <Share className="inline size-4 align-text-bottom" /> Share button in
              Safari&apos;s toolbar.
            </li>
            <li>Scroll down and tap “Add to Home Screen”.</li>
            <li>Tap “Add” — the Roofer Masters CRM icon lands on your Home Screen.</li>
          </ol>
        </DialogContent>
      </Dialog>
    </>
  );
}
