export type DocumentSymbolKind =
  | "class"
  | "interface"
  | "struct"
  | "enum"
  | "type"
  | "function"
  | "variable"
  | "access";

export type DocumentSymbol = {
  name: string;
  kind: DocumentSymbolKind;
  line: number;
  depth: number;
  params?: string;
  returnType?: string;
  access?: "public" | "private" | "protected";
};
