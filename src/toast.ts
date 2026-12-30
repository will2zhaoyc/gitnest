import { createContext, useContext } from "react";

export type ToastKind = "info" | "ok" | "error";
export type ShowToast = (text: string, kind?: ToastKind) => void;

export const ToastContext = createContext<ShowToast>(() => {});

export function useToast(): ShowToast {
  return useContext(ToastContext);
}
