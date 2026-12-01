import { useLayoutEffect, useRef } from "react";
import type { ExperimentalThreadInfoProps } from "@get-bb/plugin-sdk";
import { sidebarIcons } from "./store";

export function ThreadProjectIcon({ projectId }: ExperimentalThreadInfoProps) {
  const marker = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const root = marker.current?.parentElement;
    const rows = root?.parentElement;
    if (root?.dataset.bbPlugin !== "genidev-project-icons" || !rows) return;

    const image = document.createElement("img");
    image.className = "pi-thread-project-icon";
    image.alt = "";
    image.draggable = false;
    image.hidden = true;
    image.onload = image.onerror = () => {
      image.hidden = !image.complete || image.naturalWidth === 0;
    };

    const update = () => {
      const url = sidebarIcons.get().get(projectId)?.url;
      // The slot and the native Project row share this pane's rows container.
      // Keep React's original Folder attached so it reappears when the picture is removed.
      const folder = url ? rows.querySelector(':scope > div > dt > span > [data-icon-root][data-icon="Folder"]') : null;
      if (!folder || !url) {
        image.remove();
        return;
      }
      if (image.getAttribute("src") !== url) {
        image.hidden = true;
        image.src = url;
      }
      if (image.nextElementSibling !== folder) folder.before(image);
    };

    const observer = new MutationObserver(update);
    observer.observe(rows, { childList: true, subtree: true });
    const unsubscribe = sidebarIcons.subscribe(update);
    update();
    return () => {
      observer.disconnect();
      unsubscribe();
      image.remove();
    };
  }, [projectId]);

  return <span ref={marker} hidden />;
}
