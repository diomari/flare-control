declare module "pg" {
  export class Client {
    constructor(config: { connectionString: string });
    connect(): Promise<void>;
    query<T extends Record<string, unknown> = Record<string, unknown>>(
      text: string,
      values?: ReadonlyArray<string | number | boolean>,
    ): Promise<{
      rows: T[];
      rowCount: number | null;
    }>;
    end(): Promise<void>;
  }
}
