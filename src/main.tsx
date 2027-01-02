import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Subscription } from "rxjs";
import type { AccountProfile } from "../shared/api.ts";
import type { MealRange } from "../shared/meals.ts";
import type { Profile } from "../shared/model.ts";
import { CreateFood, EditFood, QuickMealEditor } from "./food-editor.tsx";
import { RecipeEditor } from "./recipes.tsx";
import { localDate, mealDayRange, mealWeek, recentMealRange } from "./dates.ts";
import { MealEditor } from "./meal-editor.tsx";
import type { MealEditorItem } from "./meal-editor.tsx";
import {
    buildMealDay,
    CalorieSummary,
    DailyMacros,
    MealDateHeader,
    MealFeed,
} from "./meal-feed.tsx";
import type { MealEntry } from "./meal-feed.tsx";
import { MealSearch } from "./meal-search.tsx";
import { DailyNutrition } from "./nutrition.tsx";
import { GoalsForm } from "./goals.tsx";
import { useWorkspaceRoute } from "./workspace-route.ts";
import type { CatalogItem } from "./workspace-route.ts";
import { coversMeals, workspaceView } from "./meal-cache.ts";
import type { LoadedMealRange } from "./meal-cache.ts";
import { openPullReplication } from "./replication.ts";
import { SignInForm, SignInScreen } from "./sign-in.tsx";
import {
    ApiError,
    dismissNotices,
    observeWorkspace,
    openStore,
    post,
    pruneMealCache,
    saveChange,
    sendCommands,
} from "./store.ts";
import type { CommitChange, WorkspaceData, WorkspaceStore } from "./store.ts";
import "./styles.css";
import "./meals.css";

const activeWorkspaceKey = "guacamole_active_account";
const lastSyncKeyPrefix = "guacamole_last_synced_";
const syncDateTimeFormat = new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "medium",
});
type SelectedProfile = Profile & Partial<Pick<AccountProfile, "username">>;
type Selection = SelectedProfile | "guest" | null;

/** Restores the selected workspace so it can reopen offline. */
function readSelection(): Selection {
    const stored = localStorage.getItem(activeWorkspaceKey);
    if (stored === null || stored === "guest") return stored;
    try {
        return JSON.parse(stored) as SelectedProfile | null;
    } catch {
        return null;
    }
}

/** Extracts a displayable message from an error or other thrown value. */
function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Observes the local workspace and manages background sync for signed-in
 * accounts.
 *
 * @param profile - Active account profile, or `null` to use the local demo.
 * @param week - Meal range to load on demand when outside the offline window.
 * @param updateUsername - Caches the account username reported by the server.
 * @returns The local data, selected history, and sync controls.
 */
function useWorkspace(
    profile: SelectedProfile | null,
    week: MealRange,
    updateUsername: (ownerId: string, username: string) => void,
) {
    const [workspace, setWorkspace] = useState<WorkspaceStore | null>(null);
    const [data, setData] = useState<WorkspaceData | null>(null);
    const [storageError, setStorageError] = useState("");
    const [status, setStatus] = useState("");
    const [lastSyncedAt, setLastSyncedAt] = useState(() => {
        if (!profile) return null;
        const stored = localStorage.getItem(lastSyncKeyPrefix + profile.id);
        return stored && Number.isFinite(Date.parse(stored)) ? stored : null;
    });
    const [reauth, setReauth] = useState(false);
    const [online, setOnline] = useState(() => navigator.onLine);
    const [today, setToday] = useState(localDate);
    const recent = useMemo(() => recentMealRange(today), [today]);
    const selectedRange = coversMeals(recent, week) ? undefined : week;
    const [history, setHistory] = useState<LoadedMealRange | null>(null);
    const runSync = useRef<(() => Promise<void>) | null>(null);

    useEffect(() => {
        /** Recalculates the rolling cache boundary when the local day changes. */
        function updateToday() {
            setToday(localDate());
        }
        const timer = setInterval(updateToday, 60_000);
        window.addEventListener("focus", updateToday);
        return () => {
            clearInterval(timer);
            window.removeEventListener("focus", updateToday);
        };
    }, []);

    useEffect(() => {
        if (workspace && profile) {
            pruneMealCache(workspace, recent).catch((error: unknown) =>
                setStorageError(errorMessage(error)),
            );
        }
    }, [workspace, profile, recent]);

    useEffect(() => {
        let cancelled = false;
        let subscription: Subscription | undefined;
        const workspaceProfile = profile && {
            id: profile.id,
            first_name: profile.first_name,
            last_name: profile.last_name,
            calorie_goal: profile.calorie_goal,
            ...(profile.nutrient_goals && {
                nutrient_goals: profile.nutrient_goals,
            }),
        };
        openStore(workspaceProfile)
            .then((localWorkspace) => {
                if (cancelled) return;
                setWorkspace(localWorkspace);
                subscription = observeWorkspace(
                    localWorkspace,
                    (data) => {
                        setData(data);
                        setStorageError("");
                    },
                    (error) => setStorageError(errorMessage(error)),
                );
            })
            .catch((error: unknown) => {
                if (!cancelled) setStorageError(errorMessage(error));
            });
        return () => {
            cancelled = true;
            subscription?.unsubscribe();
        };
    }, [profile]);

    useEffect(() => {
        setHistory(null);
        if (!workspace || !profile) return;
        const ownerId = profile.id;
        const username = profile.username;
        const collection = workspace;
        let running = false;
        let requested = false;
        let loadedRange: LoadedMealRange | null = null;
        let replication:
            Awaited<ReturnType<typeof openPullReplication>> | undefined;
        const controller = new AbortController();
        const { signal } = controller;

        /**
         * Syncs while online and queues overlapping requests for the current
         * run to pick up.
         */
        async function run() {
            if (signal.aborted) return;
            requested = true;
            if (running) return;
            running = true;
            try {
                do {
                    requested = false;
                    setOnline(navigator.onLine);
                    if (!navigator.onLine) {
                        setStatus(
                            "Offline. Changes are saved in this browser.",
                        );
                        break;
                    }
                    setStatus("Syncing…");
                    replication ??= await openPullReplication(
                        collection,
                        ownerId,
                        { recentMeals: recent, selectedRange },
                        signal,
                    );
                    await sendCommands(collection, ownerId, signal);
                    const reply = await replication.pull(loadedRange);
                    if (signal.aborted) return;
                    if (reply.username && reply.username !== username) {
                        updateUsername(ownerId, reply.username);
                    }
                    if (reply.history) {
                        loadedRange = reply.history;
                        setHistory(loadedRange);
                    }
                    setReauth(false);
                    if (reply.pending || reply.retry) {
                        requested = true;
                        continue;
                    }
                    const timestamp = new Date().toISOString();
                    setLastSyncedAt(timestamp);
                    try {
                        localStorage.setItem(
                            lastSyncKeyPrefix + ownerId,
                            timestamp,
                        );
                    } catch {
                        // A browser storage limit leaves the timestamp available for this session.
                    }
                    setStatus("Synced");
                } while (requested);
            } catch (error) {
                if (!signal.aborted) {
                    setReauth(
                        error instanceof ApiError && error.status === 401,
                    );
                    setStatus(
                        error instanceof ApiError
                            ? error.message
                            : "Sync unavailable. Changes are saved in this browser.",
                    );
                }
            } finally {
                running = false;
            }
        }

        runSync.current = run;
        const timer = setInterval(run, 5 * 60_000);
        window.addEventListener("online", run);
        window.addEventListener("offline", run);
        run();
        return () => {
            controller.abort();
            replication?.close().catch((error: unknown) => {
                console.error(
                    "Could not release the RxDB pull collection.",
                    error,
                );
            });
            clearInterval(timer);
            window.removeEventListener("online", run);
            window.removeEventListener("offline", run);
            runSync.current = null;
        };
    }, [workspace, profile, recent, selectedRange, updateUsername]);

    const lastSequence = data?.pending.at(-1)?.sequence;
    const staleRevision =
        history && data && history.revision < data.revision
            ? data.revision
            : undefined;
    useEffect(() => {
        if (lastSequence !== undefined || staleRevision !== undefined)
            runSync.current?.();
    }, [lastSequence, staleRevision]);

    return {
        workspace,
        data,
        status,
        lastSyncedAt,
        storageError,
        reauth,
        runSync,
        online,
        history,
    };
}

/**
 * Renders account controls and the meal, food editor, and recipe views for the
 * active workspace.
 */
function Workspace({
    profile,
    onSignIn,
    onExit,
    updateUsername,
}: {
    profile: SelectedProfile | null;
    onSignIn: (profile: AccountProfile) => void;
    onExit: () => void;
    updateUsername: (ownerId: string, username: string) => void;
}) {
    const { date, page, navigate } = useWorkspaceRoute();
    const [query, setQuery] = useState("");
    const [lastMeal, setLastMeal] = useState<MealEntry>();
    const day = useMemo(() => mealDayRange(date), [date]);
    const week = useMemo(() => mealWeek(date), [date]);
    const {
        workspace,
        data,
        status,
        lastSyncedAt,
        storageError,
        reauth,
        runSync,
        online,
        history,
    } = useWorkspace(profile, week, updateUsername);
    const pendingCount = data?.pending.length ?? 0;
    const syncDetails = [
        status === "Synced" ? "" : status,
        pendingCount ? `(${pendingCount} pending)` : "",
    ]
        .filter(Boolean)
        .join(" ");
    const lastSyncedTime = lastSyncedAt
        ? syncDateTimeFormat.format(new Date(lastSyncedAt))
        : null;
    const selectedHistory =
        history && coversMeals(history.range, week) ? history : null;
    const activeHistory =
        selectedHistory?.revision === data?.revision ? selectedHistory : null;
    const state = useMemo(() => {
        if (!data) return null;
        return profile
            ? workspaceView(data.state, data.pending, activeHistory)
            : data.state;
    }, [data, profile, activeHistory]);
    const mealDay = useMemo(
        () => state && buildMealDay(state, day, week),
        [state, day, week],
    );
    const dayAvailable =
        !profile ||
        !!activeHistory ||
        coversMeals(data?.mealCoverage ?? null, day);
    const currentMeal =
        page.kind === "edit"
            ? mealDay?.entries.find(({ meal }) => meal.id === page.id)
            : undefined;
    // Keep the same editor mounted while its historical row refreshes.
    const editingMeal =
        currentMeal ??
        (page.kind === "edit" &&
        !dayAvailable &&
        lastMeal?.meal.id === page.id &&
        lastMeal.meal.consumed_on === date
            ? lastMeal
            : undefined);
    if (editingMeal !== lastMeal) setLastMeal(editingMeal);
    const waitingForHistory = !!editingMeal && !currentMeal;
    const weekAvailable =
        !profile ||
        !!activeHistory ||
        coversMeals(data?.mealCoverage ?? null, week);
    const historyMessage = dayAvailable
        ? null
        : !online
          ? "Connect to load meals for this day."
          : reauth
            ? "Sign in again to load meals for this day."
            : !status || status === "Syncing…"
              ? "Loading meal history…"
              : "Meal history is unavailable for this day.";
    const showDate = page.kind === "meals" || page.kind === "nutrition";
    const primary = showDate || page.kind === "profile";
    const pageTitle = {
        meals: "Meals",
        nutrition: "Nutrition",
        profile: "My Profile",
        goals: "Daily goals",
        search: "Add a meal",
        create: "Log meal",
        edit: editingMeal?.food.is_hidden ? "Edit Quick Meal" : "Edit meal",
        "quick-meal": "Quick Meal",
        "edit-food": "Edit food",
        "create-food": "Create food",
        "edit-recipe": "Edit recipe",
        "create-recipe": "Create recipe",
    }[page.kind];
    const editingItem: CatalogItem | undefined =
        page.kind === "edit-food" || page.kind === "edit-recipe"
            ? {
                  kind: page.kind === "edit-food" ? "food" : "recipe",
                  id: page.id,
              }
            : undefined;

    useEffect(() => {
        window.scrollTo(0, 0);
    }, [page.kind, date]);

    const [message, setMessage] = useState("");
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const saving = useRef(false);

    /** Saves a change locally and reports success or failure to the user. */
    const commit: CommitChange = async (change, success) => {
        if (saving.current || !workspace) return false;
        saving.current = true;
        setBusy(true);
        setMessage("");
        setError("");
        try {
            await saveChange(
                workspace,
                change,
                profile ? { history: activeHistory } : null,
            );
            setMessage(success);
            return true;
        } catch (error) {
            setError(`Could not save this change. ${errorMessage(error)}`);
            return false;
        } finally {
            saving.current = false;
            setBusy(false);
        }
    };

    /** Ends the API session and returns to the sign-in screen. */
    async function logout() {
        setError("");
        try {
            await post("logout", {});
            onExit();
        } catch (error) {
            setError(`Could not sign out. ${errorMessage(error)}`);
        }
    }

    /** Opens the meal form for a newly saved catalog item. */
    function logNewItem(kind: CatalogItem["kind"], id: string) {
        navigate({ kind: "create", item: { kind, id } }, date, true);
    }

    /** Returns to the diary for the date saved by a meal form. */
    function returnToDiary(nextDate: string) {
        navigate({ kind: "meals" }, nextDate, true);
    }

    /** Returns from the current subpage to its parent screen. */
    function goBack() {
        if (page.kind === "goals") {
            navigate({ kind: "profile" }, date, true);
            return;
        }
        if (editingItem) {
            navigate(
                state && !editorItem
                    ? { kind: "search" }
                    : { kind: "create", item: editingItem },
                date,
                true,
            );
            return;
        }
        const kind =
            page.kind === "create" ||
            page.kind === "quick-meal" ||
            page.kind === "create-food" ||
            page.kind === "create-recipe"
                ? "search"
                : "meals";
        navigate({ kind }, date, true);
    }

    // Keep the meal form mounted so going back preserves the draft.
    const newMealItem = page.kind === "create" ? page.item : editingItem;
    let editorItem: MealEditorItem | undefined;
    if (state && newMealItem) {
        const item = newMealItem;
        if (item.kind === "food") {
            const food = state.foods.find(
                ({ id, is_hidden }) => id === item.id && !is_hidden,
            );
            if (food) editorItem = { kind: "food", food };
        } else {
            const recipe = state.recipes.find(
                ({ id, ad_hoc }) => id === item.id && !ad_hoc,
            );
            if (recipe) {
                editorItem = {
                    kind: "recipe",
                    recipe,
                    foods: new Map(state.foods.map((food) => [food.id, food])),
                    ingredients: state.ingredients.filter(
                        ({ recipe_id }) => recipe_id === recipe.id,
                    ),
                };
            }
        }
    } else if (editingMeal) {
        editorItem = { kind: "food", ...editingMeal };
    }

    return (
        <main
            className={
                primary
                    ? "workspace meal-workspace meal-workspace-primary"
                    : "workspace meal-workspace"
            }
        >
            {showDate ? (
                <MealDateHeader
                    date={date}
                    onDate={(date) => navigate(page, date)}
                />
            ) : page.kind === "profile" ? (
                <header className="meal-profile-header">
                    <h1>{pageTitle}</h1>
                </header>
            ) : (
                <header className="meal-subpage-header">
                    <button
                        type="button"
                        aria-label="Back"
                        onClick={goBack}
                        disabled={busy}
                    >
                        ‹
                    </button>
                    <h1>{pageTitle}</h1>
                </header>
            )}
            {reauth && (
                <section className="workspace-reauth">
                    <h2>Sign in again</h2>
                    <p>Sign in to resume syncing your saved changes.</p>
                    <SignInForm onSignIn={onSignIn} />
                </section>
            )}
            {storageError && (
                <p role="alert">
                    Could not open browser storage. {storageError}
                </p>
            )}
            {error && (
                <p className="meal-feedback" role="alert">
                    {error}
                </p>
            )}
            {message && (
                <p className="visually-hidden" role="status">
                    {message}
                </p>
            )}
            {data && workspace && data.notices.length > 0 && (
                <div className="meal-panel" role="alert">
                    <p>Some changes conflicted with synced data.</p>
                    <ul>
                        {data.notices.map(({ sequence, message }) => (
                            <li key={sequence}>{message}</li>
                        ))}
                    </ul>
                    <button
                        type="button"
                        onClick={() =>
                            dismissNotices(workspace).catch((error: unknown) =>
                                setError(errorMessage(error)),
                            )
                        }
                    >
                        Dismiss notices
                    </button>
                </div>
            )}
            {!data && !storageError && (
                <p className="meal-empty" role="status">
                    Opening your workspace…
                </p>
            )}
            {data && state && mealDay && (
                <>
                    {showDate && (
                        <CalorieSummary
                            view={mealDay}
                            goal={state.profile.calorie_goal}
                            dayAvailable={dayAvailable}
                            weekAvailable={weekAvailable}
                        />
                    )}
                    {page.kind === "meals" && (
                        <>
                            <DailyMacros
                                view={mealDay}
                                available={dayAvailable}
                                goals={state.profile.nutrient_goals}
                            />
                            <MealFeed
                                entries={mealDay.entries}
                                historyMessage={historyMessage}
                                onEdit={(id) => navigate({ kind: "edit", id })}
                            />
                            {historyMessage &&
                                profile &&
                                online &&
                                !reauth &&
                                status !== "Syncing…" && (
                                    <button
                                        type="button"
                                        onClick={() => runSync.current?.()}
                                    >
                                        Sync now
                                    </button>
                                )}
                            <button
                                type="button"
                                className="meal-add"
                                aria-label="Add meal"
                                onClick={() => {
                                    setQuery("");
                                    navigate({ kind: "search" });
                                }}
                            >
                                <span
                                    className="meal-add-icon"
                                    aria-hidden="true"
                                />
                            </button>
                        </>
                    )}
                    {page.kind === "nutrition" && (
                        <div className="meal-nutrition">
                            <DailyNutrition
                                totals={mealDay.nutrientTotals}
                                available={dayAvailable}
                                goals={state.profile.nutrient_goals}
                            />
                        </div>
                    )}
                    {page.kind === "profile" && (
                        <div className="meal-profile">
                            <section className="meal-panel">
                                <h2>Account</h2>
                                <div className="meal-account-profile">
                                    <img
                                        src="/icon-192.png"
                                        width="72"
                                        height="72"
                                        alt=""
                                    />
                                    <p className="meal-account-name">
                                        {profile
                                            ? `${profile.first_name} ${profile.last_name}`
                                            : "Guest mode"}
                                    </p>
                                    {profile?.username && (
                                        <p className="meal-account-username">
                                            @{profile.username}
                                        </p>
                                    )}
                                </div>
                                <div className="meal-account-actions">
                                    <button
                                        type="button"
                                        onClick={() =>
                                            navigate({ kind: "goals" })
                                        }
                                    >
                                        Daily goals
                                    </button>
                                    {profile && (
                                        <>
                                            <hr className="meal-account-divider" />
                                            <button
                                                type="button"
                                                className="meal-sync-button"
                                                aria-labelledby="meal-sync-label"
                                                aria-describedby="meal-sync-description"
                                                onClick={() =>
                                                    runSync.current?.()
                                                }
                                            >
                                                <span id="meal-sync-label">
                                                    Sync now
                                                </span>
                                                <span
                                                    id="meal-sync-description"
                                                    className="meal-sync-description"
                                                >
                                                    {lastSyncedAt && (
                                                        <span>
                                                            Last synced{" "}
                                                            <time
                                                                dateTime={
                                                                    lastSyncedAt
                                                                }
                                                            >
                                                                {lastSyncedTime}
                                                            </time>
                                                        </span>
                                                    )}
                                                    {syncDetails && (
                                                        <span>
                                                            {syncDetails}
                                                        </span>
                                                    )}
                                                    {!lastSyncedAt &&
                                                        !syncDetails &&
                                                        "Never synced"}
                                                </span>
                                            </button>
                                            <span
                                                className="visually-hidden"
                                                role="status"
                                            >
                                                {syncDetails || status}
                                            </span>
                                        </>
                                    )}
                                    <button
                                        type="button"
                                        className={
                                            profile ? "meal-danger" : undefined
                                        }
                                        onClick={profile ? logout : onExit}
                                    >
                                        {profile ? "Sign out" : "Go to sign in"}
                                    </button>
                                </div>
                            </section>
                        </div>
                    )}
                    {page.kind === "goals" && (
                        <GoalsForm
                            profile={state.profile}
                            busy={busy}
                            commit={commit}
                            onSaved={goBack}
                        />
                    )}
                    {page.kind === "search" && (
                        <MealSearch
                            state={state}
                            query={query}
                            onQuery={setQuery}
                            onSelect={(item) =>
                                navigate({ kind: "create", item })
                            }
                            onQuickMeal={() => navigate({ kind: "quick-meal" })}
                            onCreateFood={() =>
                                navigate({ kind: "create-food" })
                            }
                            onCreateRecipe={() =>
                                navigate({ kind: "create-recipe" })
                            }
                        />
                    )}
                    {(newMealItem || page.kind === "edit") && (
                        <div hidden={editingItem !== undefined}>
                            {waitingForHistory && (
                                <p className="meal-empty" role="status">
                                    {historyMessage}
                                </p>
                            )}
                            {editingMeal?.food.is_hidden ? (
                                <QuickMealEditor
                                    key={editingMeal.meal.id}
                                    entry={editingMeal}
                                    date={date}
                                    commit={commit}
                                    busy={busy || waitingForHistory}
                                    onSaved={returnToDiary}
                                />
                            ) : editorItem ? (
                                <MealEditor
                                    key={
                                        page.kind === "edit"
                                            ? page.id
                                            : newMealItem?.id
                                    }
                                    item={editorItem}
                                    date={date}
                                    commit={commit}
                                    busy={busy || waitingForHistory}
                                    onSaved={returnToDiary}
                                    onEditItem={({ kind, id }) =>
                                        navigate({
                                            kind:
                                                kind === "food"
                                                    ? "edit-food"
                                                    : "edit-recipe",
                                            id,
                                        })
                                    }
                                />
                            ) : (
                                <p className="meal-empty">
                                    {page.kind === "edit" && historyMessage
                                        ? historyMessage
                                        : "This meal or catalog item is no longer available."}
                                </p>
                            )}
                        </div>
                    )}
                    {page.kind === "quick-meal" && (
                        <QuickMealEditor
                            date={date}
                            commit={commit}
                            busy={busy}
                            onSaved={returnToDiary}
                        />
                    )}
                    {page.kind === "create-food" && (
                        <CreateFood
                            busy={busy}
                            commit={commit}
                            onSaved={(id) => logNewItem("food", id)}
                        />
                    )}
                    {page.kind === "edit-food" && (
                        <EditFood
                            key={page.id}
                            initialFoodId={page.id}
                            foods={state.foods}
                            commit={commit}
                            busy={busy}
                            mealUsage={data.mealUsage}
                            onDeleted={() =>
                                navigate({ kind: "search" }, date, true)
                            }
                        />
                    )}
                    {page.kind === "create-recipe" && (
                        <RecipeEditor
                            state={state}
                            commit={commit}
                            busy={busy}
                            date={date}
                            onCreated={(id) => logNewItem("recipe", id)}
                            onLogged={() =>
                                navigate({ kind: "meals" }, date, true)
                            }
                        />
                    )}
                    {page.kind === "edit-recipe" &&
                        (editorItem?.kind === "recipe" ? (
                            <RecipeEditor
                                key={editorItem.recipe.id}
                                recipe={editorItem.recipe}
                                state={state}
                                commit={commit}
                                busy={busy}
                                mealUsage={data.mealUsage}
                                onDeleted={() =>
                                    navigate({ kind: "search" }, date, true)
                                }
                            />
                        ) : (
                            <p className="meal-empty">
                                This recipe is unavailable.
                            </p>
                        ))}
                </>
            )}
            {primary && (
                <nav className="meal-bottom-nav" aria-label="Workspace">
                    <button
                        type="button"
                        aria-current={
                            page.kind === "meals" ? "page" : undefined
                        }
                        onClick={() => navigate({ kind: "meals" })}
                    >
                        <span
                            className="meal-tab-icon meal-tab-avocado"
                            aria-hidden="true"
                        />
                        Meals
                    </button>
                    <button
                        type="button"
                        aria-current={
                            page.kind === "nutrition" ? "page" : undefined
                        }
                        onClick={() => navigate({ kind: "nutrition" })}
                    >
                        <span
                            className="meal-tab-icon meal-tab-graph"
                            aria-hidden="true"
                        />
                        Nutrition
                    </button>
                    <button
                        type="button"
                        aria-current={
                            page.kind === "profile" ? "page" : undefined
                        }
                        onClick={() => navigate({ kind: "profile" })}
                    >
                        <span
                            className="meal-tab-icon meal-tab-person"
                            aria-hidden="true"
                        />
                        My Profile
                    </button>
                </nav>
            )}
        </main>
    );
}

/**
 * Mounts the first screen or selected workspace and keeps selection in
 * sync across tabs.
 */
function App() {
    const [selection, setSelection] = useState(readSelection);
    useEffect(() => {
        /**
         * Reloads the selection when another tab changes or clears local
         * storage.
         */
        function update(event: StorageEvent) {
            if (event.key === activeWorkspaceKey || event.key === null)
                setSelection(readSelection());
        }
        window.addEventListener("storage", update);
        return () => window.removeEventListener("storage", update);
    }, []);

    /** Saves or clears the active workspace and updates the current tab. */
    const select = useCallback(function select(workspace: Selection) {
        if (workspace === null) {
            localStorage.removeItem(activeWorkspaceKey);
            window.history.replaceState(
                null,
                "",
                window.location.pathname + window.location.search,
            );
        } else
            localStorage.setItem(
                activeWorkspaceKey,
                workspace === "guest" ? workspace : JSON.stringify(workspace),
            );
        setSelection(workspace);
    }, []);

    /** Caches the authenticated username while the account is still selected. */
    const updateUsername = useCallback(
        function updateUsername(ownerId: string, username: string) {
            const active = readSelection();
            if (
                active &&
                active !== "guest" &&
                active.id === ownerId &&
                active.username !== username
            ) {
                select({ ...active, username });
            }
        },
        [select],
    );

    if (selection === null) {
        return (
            <SignInScreen
                onSignIn={select}
                onContinueAsGuest={() => select("guest")}
            />
        );
    }

    const profile = selection === "guest" ? null : selection;
    return (
        <Workspace
            key={profile?.id ?? "guest"}
            profile={profile}
            onSignIn={select}
            onExit={() => select(null)}
            updateUsername={updateUsername}
        />
    );
}

const root = document.getElementById("root");
if (!root) throw new Error("The application root is missing.");
createRoot(root).render(<App />);
