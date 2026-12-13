import {
  supabase,
  emailRedirectTo,
  announceAuthChange,
  showNotConfigured,
  loadProfile,
  setStatus,
  withForm,
  authErrorMessage,
  isSessionGone,
  endStaleSession,
  verifySession,
} from "../shared.js?v=4";

const accountView = document.querySelector("#account-view");
const profileForm = document.querySelector("#profile-form");
const emailForm = document.querySelector("#email-form");
const passwordForm = document.querySelector("#password-form");

if (!supabase) {
  showNotConfigured();
  throw new Error("Members API client is missing");
}

let user = null;
let profile = null;

// Filling in the page ------------------------------------------------------

const showProfile = () => {
  profileForm.full_name.value = profile.full_name ?? "";
  profileForm.pronouns.value = profile.pronouns ?? "";
};

const start = async (sessionUser) => {
  if (!(await verifySession())) return;
  user = sessionUser;
  emailForm.email.value = user.email;
  profile = (await loadProfile(user.id)) ?? { id: user.id };
  accountView.hidden = false;
  showProfile();

  // The studio account isn't a member: no pronouns.
  document.querySelector("#pronouns-field").hidden = Boolean(profile.is_admin);

  // Arrived from a "reset your password" email.
  if (window.location.hash === "#password") {
    setStatus(passwordForm, "Choose a new password.");
    passwordForm.password.focus();
  }
};

supabase.auth.onAuthStateChange((_event, session) => {
  // Deferred so handlers run after the login state has settled.
  setTimeout(() => {
    announceAuthChange();
    if (!session) {
      window.location.replace("/members/");
    } else if (user?.id !== session.user.id) {
      start(session.user);
    } else {
      user = session.user;
    }
  });
});

// Saving -------------------------------------------------------------------

// Updates the member's profile row and refreshes the page from the result.
const saveProfile = async (form, changes, successMessage) => {
  const { data, error } = await supabase
    .from("profiles")
    .update(changes)
    .eq("id", user.id)
    .select()
    .single();

  if (error) {
    console.error(error);
    setStatus(form, "Couldn't save. Please try again.", true);
    return;
  }
  profile = data;
  showProfile();
  setStatus(form, successMessage);
};

profileForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const data = new FormData(profileForm);
  withForm(profileForm, "Saving…", () =>
    saveProfile(
      profileForm,
      {
        full_name: data.get("full_name").trim(),
        pronouns: data.get("pronouns").trim() || null,
      },
      "Profile saved.",
    ),
  );
});

emailForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const email = emailForm.email.value.trim();
  if (email === user.email) {
    setStatus(emailForm, "That's already your email.");
    return;
  }

  withForm(emailForm, "Saving…", async () => {
    const { data, error } = await supabase.auth.updateUser(
      { email },
      { emailRedirectTo },
    );
    if (isSessionGone(error)) {
      await endStaleSession();
    } else if (error) {
      console.error(error);
      setStatus(
        emailForm,
        error.code === "email_exists"
          ? "Another account already uses that email."
          : authErrorMessage(error),
        true,
      );
    } else if (data.user.email === email) {
      setStatus(emailForm, "Email updated.");
    } else {
      // Not used now (email changes apply straight away); kept in case
      // email confirmation is added.
      setStatus(
        emailForm,
        `We've sent a confirmation link to ${email}. Your email changes once you click it (you may also get a link at your current address).`,
      );
    }
  });
});

passwordForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const data = new FormData(passwordForm);
  if (data.get("password") !== data.get("confirm")) {
    setStatus(passwordForm, "Passwords don't match.", true);
    return;
  }

  withForm(passwordForm, "Saving…", async () => {
    const { error } = await supabase.auth.updateUser({
      password: data.get("password"),
    });
    if (isSessionGone(error)) {
      await endStaleSession();
    } else if (error) {
      console.error(error);
      setStatus(
        passwordForm,
        error.code === "same_password"
          ? "That's already your password. Choose a different one."
          : authErrorMessage(error),
        true,
      );
    } else {
      passwordForm.reset();
      setStatus(passwordForm, "Password saved.");
    }
  });
});
