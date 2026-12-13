// <site-nav>: the main navigation shared by every page.
// Shows "My account" (with a hover menu) instead of "Login" when this
// browser has a member session. It reads a flag members/db.js keeps in
// localStorage, so public pages don't have to load the members client.

const LINKS = [
  ["/", "Home"],
  ["/about/", "About"],
  ["/membership/", "Membership"],
];

// Set by members/db.js while this browser is logged in.
const SIGNED_IN_KEY = "evpc-signed-in";

// Set by the members pages (members/shared.js) for studio admins.
const ADMIN_KEY = "evpc-studio-admin";

const isAdmin = () => {
  try {
    return localStorage.getItem(ADMIN_KEY) === "1";
  } catch {
    return false;
  }
};

const isLoggedIn = () => {
  try {
    return localStorage.getItem(SIGNED_IN_KEY) === "1";
  } catch {
    return false;
  }
};

const currentPath = () => {
  const { pathname } = window.location;
  return pathname.endsWith("/") ? pathname : `${pathname}/`;
};

class SiteNav extends HTMLElement {
  connectedCallback() {
    this.render();
    // Fired by the members pages on login/logout, and by other tabs.
    window.addEventListener("member-auth-change", this.render);
    window.addEventListener("storage", this.render);
  }

  disconnectedCallback() {
    window.removeEventListener("member-auth-change", this.render);
    window.removeEventListener("storage", this.render);
  }

  render = () => {
    const loggedIn = isLoggedIn();
    const links = loggedIn ? LINKS : [...LINKS, ["/members/", "Login"]];

    const nav = document.createElement("nav");
    nav.className = "site-nav";
    nav.setAttribute("aria-label", "Main navigation");
    nav.innerHTML = `
      <button class="menu-toggle" type="button" aria-expanded="false" aria-controls="nav-links">
        <span class="menu-icon" aria-hidden="true"><span></span><span></span><span></span></span>
        Menu
      </button>
      <div class="nav-links" id="nav-links"></div>`;

    const toggle = nav.querySelector(".menu-toggle");
    const linkList = nav.querySelector(".nav-links");
    const here = currentPath();

    const makeLink = ([href, label]) => {
      const link = document.createElement("a");
      link.href = href;
      link.textContent = label;
      if (href === here) link.setAttribute("aria-current", "page");
      link.addEventListener("click", () => {
        nav.classList.remove("is-open");
        toggle.setAttribute("aria-expanded", "false");
      });
      return link;
    };

    linkList.append(...links.map(makeLink));
    if (loggedIn) linkList.append(this.accountMenu(makeLink, here));

    toggle.addEventListener("click", () => {
      const isOpen = nav.classList.toggle("is-open");
      toggle.setAttribute("aria-expanded", isOpen);
    });

    this.replaceChildren(nav);
  };

  // "My account" with a menu that opens on hover or keyboard focus.
  accountMenu(makeLink, here) {
    const menu = document.createElement("div");
    menu.className = "nav-menu";

    const trigger = makeLink(["/members/account/", "My account"]);
    if (here.startsWith("/members/")) trigger.setAttribute("aria-current", "page");
    trigger.setAttribute("aria-haspopup", "true");

    const submenu = document.createElement("div");
    submenu.className = "nav-submenu";
    const signOut = document.createElement("button");
    signOut.type = "button";
    signOut.textContent = "Sign out";
    signOut.addEventListener("click", async () => {
      // Loaded on demand so public pages don't pull in the members client.
      const { supabase } = await import("/members/db.js?v=1");
      // Ends only this browser's login, not the member's other devices.
      await supabase.auth.signOut();
      try {
        localStorage.removeItem(ADMIN_KEY);
      } catch {}
      window.location.assign("/members/");
    });
    // The studio account has no bisque log; it sees every member instead.
    const links = isAdmin()
      ? [
          ["/members/", "Home"],
          ["/members/invoices/", "Invoices"],
          ["/members/kiln/", "Kiln"],
          ["/members/admin/", "Members"],
          ["/members/account/", "Account settings"],
        ]
      : [
          ["/members/", "Home"],
          ["/members/bisque/", "Bisque log"],
          ["/members/invoices/", "Invoices"],
          ["/members/account/", "Account settings"],
        ];
    submenu.append(...links.map(makeLink), signOut);

    menu.append(trigger, submenu);
    return menu;
  }
}

customElements.define("site-nav", SiteNav);
