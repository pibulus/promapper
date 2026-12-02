// SoftStack Passport — canonical module.
// Vendored into TalkType, ZipList, QRBuddy, and ProMapper. Test vectors live in
// test-vectors.json; a drift test hashes this file set in every app.

export * from "./code.js";
export * from "./identity.js";
export * from "./palettes.js";
export * from "./skins.js";
export * from "./card.html.js";
// `avatar.js` is intentionally not re-exported: it pulls `@dicebear/*`, and
// server-side callers of this index (edge functions, email) do not need faces.
// Card wrappers import it directly.

/* ── two faces ──────────────────────────────────────────────────────────────
   renderMembershipCard({ face: "auto" }) emits both faces and the wrapper
   carries `data-passport-flip`. These helpers are the whole controller, so no
   app has to re-implement the flip (and get it subtly different). */

export function togglePassportFace(target) {
	const el =
		typeof target === "string"
			? document.querySelector(target)
			: target?.closest?.("[data-passport-flip]") || target;
	if (!el || el.dataset.passportFlip === undefined) return null;

	const next = el.dataset.passportFlip === "back" ? "front" : "back";
	el.dataset.passportFlip = next;

	const back = el.querySelector(".passport-card-back");
	if (back) back.setAttribute("aria-hidden", next === "back" ? "false" : "true");

	el.querySelectorAll("[data-passport-flip-toggle]").forEach((btn) => {
		const isBackButton = btn.classList.contains("passport-back-btn");
		btn.setAttribute("aria-pressed", next === "back" ? "true" : "false");
		if (!isBackButton) btn.textContent = next === "back" ? "Front" : "Show code";
	});

	return next;
}

/**
 * Delegated flip wiring — call once after the card mounts.
 * `root` defaults to document, so repeated calls are cheap and idempotent.
 */
export function wirePassportFlip(root = document) {
	if (!root || root.__passportFlipWired) return root;
	root.__passportFlipWired = true;
	root.addEventListener("click", (event) => {
		const btn = event.target.closest?.("[data-passport-flip-toggle]");
		if (!btn) return;
		event.preventDefault();
		event.stopPropagation();
		togglePassportFace(btn);
	});
	return root;
}
