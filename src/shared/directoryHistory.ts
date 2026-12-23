export type DirectoryHistoryKind = "git" | "svn";

export type DirectoryHistoryCommit = {
  id: string;
  subject: string;
  author: string;
  date: string;
};

export type DirectoryHistoryPage = {
  commits: DirectoryHistoryCommit[];
  next: number | null;
};

export type DirectoryHistoryChange = {
  path: string;
  previousPath?: string;
  status: "added" | "modified" | "deleted" | "renamed" | "copied" | "replaced";
  directory?: boolean;
};

export type DirectoryHistoryDetails = {
  message: string;
  changes: DirectoryHistoryChange[];
};

export type DirectoryHistoryDiffLine = {
  kind: "equal" | "add" | "del";
  text: string;
  oldLine: number | null;
  newLine: number | null;
};

export type DirectoryHistoryDiff = {
  hunks: DirectoryHistoryDiffLine[][];
  metadata: string;
  truncated: boolean;
};

export type DirectoryHistoryBridge = {
  detect: (directory: string) => Promise<DirectoryHistoryKind | null>;
  open: (directory: string) => Promise<void>;
  info: () => Promise<{ directory: string; kind: DirectoryHistoryKind }>;
  page: (cursor: number | null, refresh?: boolean) => Promise<DirectoryHistoryPage>;
  details: (revision: string) => Promise<DirectoryHistoryDetails>;
  diff: (revision: string, index: number) => Promise<DirectoryHistoryDiff>;
};
