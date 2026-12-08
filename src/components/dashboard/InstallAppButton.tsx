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
import { useUiLanguage } from "./CrmContext";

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
  const { t } = useUiLanguage();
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
        title={t("installAppTitle")}
        onClick={() => {
          if (deferred) {
            void deferred.prompt().then(() => setDeferred(null));
          } else {
            setIosGuidance(true);
          }
        }}
      >
        <Download className="size-4" />
        {!compact && t("installApp")}
      </Button>
      <Dialog open={iosGuidance} onOpenChange={setIosGuidance}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("installDialogTitle")}</DialogTitle>
            <DialogDescription>{t("installDialogBody")}</DialogDescription>
          </DialogHeader>
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            <li>
              {t("installStep1a")} <Share className="inline size-4 align-text-bottom" />{" "}
              {t("installStep1b")}
            </li>
            <li>{t("installStep2")}</li>
            <li>{t("installStep3")}</li>
          </ol>
        </DialogContent>
      </Dialog>
    </>
  );
}
