import { act } from "@testing-library/react";

/**
 * Deja terminar lo que el render dejó en curso (un import() de next/dynamic, la posición de un flotante,
 * una consulta) para que el test no se vaya con una actualización de estado pendiente.
 */
export const settleUpdates = (): Promise<void> =>
  act(
    () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      }),
  );
