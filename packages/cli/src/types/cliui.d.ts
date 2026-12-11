declare module "cliui" {
  interface Column {
    text: string;
    width?: number;
    align?: "right" | "left" | "center";
    padding?: [number, number, number, number];
    border?: boolean;
  }
  interface UI {
    div(...columns: Array<string | Column>): void;
    span(...columns: Array<string | Column>): void;
    toString(): string;
  }
  export default function cliui(options?: {
    width?: number;
    wrap?: boolean;
  }): UI;
}
