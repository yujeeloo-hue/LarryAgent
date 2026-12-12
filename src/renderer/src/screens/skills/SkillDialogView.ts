import "./skill-dialog.css";
import { AppDropdown } from "../../ui/appDropdown.js";
import { t } from "../../../../i18n/t.js";

export type SkillDialogDraft = {
  id?: string;
  name: string;
  description: string;
  body: string;
  enabled: boolean;
  project: string;
};

export type SkillDialogResult = SkillDialogDraft | null;

export type SkillProjectOption = { value: string; label: string };

export type SkillDialogOptions = Partial<SkillDialogDraft> & {
  projectOptions?: readonly (string | SkillProjectOption)[];
};

export function showSkillDialog(
  initial?: SkillDialogOptions,
): Promise<SkillDialogResult> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "skill-dialog-overlay";
    overlay.setAttribute("role", "presentation");

    const dialog = document.createElement("div");
    dialog.className = "skill-dialog";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "skill-dialog-title");

    const title = document.createElement("h2");
    title.id = "skill-dialog-title";
    title.className = "skill-dialog-title";
    title.textContent = initial?.id ? t("Edit skill") : t("Add skill");

    const form = document.createElement("form");
    form.className = "skill-dialog-form";

    const nameField = fieldBlock(t("Name (slug)"));
    const nameInput = document.createElement("input");
    nameInput.className = "skill-dialog-input";
    nameInput.type = "text";
    nameInput.required = true;
    nameInput.placeholder = "my-skill";
    nameInput.pattern = "[a-z0-9]+(-[a-z0-9]+)*";
    nameInput.title = t("Lowercase letters, numbers, and hyphens");
    nameInput.value = initial?.name ?? "";
    nameField.append(nameInput);

    const descField = fieldBlock(t("Description"));
    const descInput = document.createElement("textarea");
    descInput.className = "skill-dialog-textarea";
    descInput.rows = 3;
    descInput.required = true;
    descInput.maxLength = 1024;
    descInput.placeholder =
      t("Third-person summary of what this skill does and when to use it.");
    descInput.value = initial?.description ?? "";
    descField.append(descInput);

    const projectField = fieldBlock(t("Project"));
    const projectChoices: SkillProjectOption[] = [];
    const chosen = new Set<string>();
    const addProject = (slug: string, label?: string) => {
      const value = slug.trim().toLowerCase();
      if (!value || chosen.has(value)) return;
      chosen.add(value);
      projectChoices.push({ value, label: (label ?? "").trim() || value });
    };
    for (const entry of initial?.projectOptions ?? []) {
      if (typeof entry === "string") addProject(entry);
      else if (entry) addProject(entry.value, entry.label);
    }
    const initialProject = (initial?.project ?? "").trim().toLowerCase();
    if (initialProject && !chosen.has(initialProject)) {
      chosen.add(initialProject);
      projectChoices.unshift({ value: initialProject, label: initialProject });
    }
    const projectPicker = new AppDropdown(
      [
        { value: "", label: t("Universal") },
        ...projectChoices.map(({ value, label }) => ({ value, label })),
      ],
      initialProject,
      { className: "skill-dialog-project", ariaLabel: t("Skill project") },
    );
    projectField.append(projectPicker.el);

    const bodyField = fieldBlock(t("Instructions (markdown body)"));
    const bodyInput = document.createElement("textarea");
    bodyInput.className = "skill-dialog-textarea skill-dialog-body";
    bodyInput.rows = 12;
    bodyInput.placeholder = "# Title\n\n## Instructions\n…";
    bodyInput.value = initial?.body ?? "";
    bodyField.append(bodyInput);

    const enabledField = document.createElement("label");
    enabledField.className = "skill-dialog-check";
    const enabledInput = document.createElement("input");
    enabledInput.type = "checkbox";
    enabledInput.checked = initial?.enabled !== false;
    const enabledText = document.createElement("span");
    enabledText.textContent = t("Enabled (include in agent catalog)");
    enabledField.append(enabledInput, enabledText);

    const errorEl = document.createElement("p");
    errorEl.className = "skill-dialog-error";
    errorEl.hidden = true;

    const actions = document.createElement("div");
    actions.className = "skill-dialog-actions";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "skill-dialog-btn";
    cancelBtn.textContent = t("Cancel");
    const saveBtn = document.createElement("button");
    saveBtn.type = "submit";
    saveBtn.className = "skill-dialog-btn skill-dialog-btn-confirm action-primary";
    saveBtn.textContent = t("Save");
    actions.append(cancelBtn, saveBtn);

    form.append(
      nameField,
      descField,
      projectField,
      bodyField,
      enabledField,
      errorEl,
      actions,
    );
    dialog.append(title, form);
    overlay.append(dialog);
    document.body.append(overlay);

    const close = (result: SkillDialogResult) => {
      overlay.remove();
      window.removeEventListener("keydown", onKeyDown);
      resolve(result);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (projectPicker.ownsEvent(event)) return;
        event.preventDefault();
        close(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);

    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) close(null);
    });
    cancelBtn.addEventListener("click", () => close(null));

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      errorEl.hidden = true;
      const name = nameInput.value.trim().toLowerCase();
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64) {
        errorEl.textContent =
          t("Name must be a lowercase slug (letters, numbers, hyphens; max 64).");
        errorEl.hidden = false;
        return;
      }
      const description = descInput.value.trim();
      if (!description) {
        errorEl.textContent = t("Description is required.");
        errorEl.hidden = false;
        return;
      }
      const draft: SkillDialogDraft = {
        name,
        description,
        body: bodyInput.value,
        enabled: enabledInput.checked,
        project: projectPicker.value,
      };
      if (initial?.id) draft.id = initial.id;
      close(draft);
    });

    queueMicrotask(() => nameInput.focus());
  });
}

function fieldBlock(labelText: string): HTMLElement {
  const field = document.createElement("div");
  field.className = "skill-dialog-field";
  const label = document.createElement("label");
  label.className = "skill-dialog-label";
  label.textContent = labelText;
  field.append(label);
  return field;
}
