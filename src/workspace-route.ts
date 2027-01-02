import { useEffect, useState } from "react";
import { localDate } from "./dates.ts";

export type CatalogItem = { kind: "food" | "recipe"; id: string };

export type WorkspacePage =
    | {
          kind:
              | "meals"
              | "nutrition"
              | "profile"
              | "goals"
              | "search"
              | "quick-meal"
              | "create-food"
              | "create-recipe";
      }
    | { kind: "create"; item: CatalogItem }
    | { kind: "edit" | "edit-food" | "edit-recipe"; id: string };

/** Restores the selected date and screen from the browser URL. */
function readRoute(): { date: string; page: WorkspacePage } {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const requested = params.get("date");
    const date =
        requested &&
        /^\d{4}-\d{2}-\d{2}$/.test(requested) &&
        localDate(new Date(`${requested}T12:00:00`)) === requested
            ? requested
            : localDate();
    const kind = params.get("page");
    const id = params.get("id");
    const item = params.get("item");
    if (kind === "create" && id && (item === "food" || item === "recipe")) {
        return { date, page: { kind, item: { kind: item, id } } };
    }
    if (
        (kind === "edit" || kind === "edit-food" || kind === "edit-recipe") &&
        id
    ) {
        return { date, page: { kind, id } };
    }
    if (
        kind === "nutrition" ||
        kind === "profile" ||
        kind === "goals" ||
        kind === "search" ||
        kind === "quick-meal" ||
        kind === "create-food" ||
        kind === "create-recipe"
    ) {
        return { date, page: { kind } };
    }
    return { date, page: { kind: "meals" } };
}

/** Keeps workspace screens in browser history, including the selected day. */
export function useWorkspaceRoute() {
    const [route, setRoute] = useState(readRoute);

    useEffect(() => {
        /** Restores navigation after a browser Back or Forward action. */
        function restore() {
            setRoute(readRoute());
        }
        window.addEventListener("popstate", restore);
        window.addEventListener("hashchange", restore);
        return () => {
            window.removeEventListener("popstate", restore);
            window.removeEventListener("hashchange", restore);
        };
    }, []);

    /** Opens a screen, optionally replacing a completed or dismissed form. */
    function navigate(page: WorkspacePage, date = route.date, replace = false) {
        const params = new URLSearchParams({ page: page.kind, date });
        if (page.kind === "create") {
            params.set("item", page.item.kind);
            params.set("id", page.item.id);
        }
        if ("id" in page) {
            params.set("id", page.id);
        }
        const hash = `#${params}`;
        if (window.location.hash === hash) return;
        const previousHash: unknown = window.history.state;
        if (replace && previousHash === hash) {
            window.history.back();
            return;
        }
        if (replace) {
            window.history.replaceState(null, "", hash);
        } else {
            window.history.pushState(
                page.kind === "goals" ||
                    page.kind === "edit-food" ||
                    page.kind === "quick-meal" ||
                    page.kind === "create-food" ||
                    page.kind === "edit-recipe" ||
                    page.kind === "create-recipe"
                    ? window.location.hash
                    : null,
                "",
                hash,
            );
        }
        setRoute({ date, page });
    }

    return { ...route, navigate };
}
