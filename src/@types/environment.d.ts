declare global {
  namespace NodeJS {
    interface ProcessEnv {
      DB_HOST: string;
      DB_PORT: string;
      DB_NAME: string;
      DB_USER_NAME: string;
      DB_USER_PWD: string;
      DB_SSL?: string;

      ERGO_NODE_ADDRESS: string;
      ERGO_NODE_HOST: string;

      REDIS_HOST?: string;
      REDIS_PORT?: string;
      REDIS_USER_NAME?: string;
      REDIS_USER_PWD?: string;

      MAX_QUERY_DEPTH?: string;
      MAX_ROOT_FIELDS?: string;
      MAX_FIELDS?: string;
      MAX_NODES?: string;
      MAX_QUERY_LENGTH?: string;
      MAX_VALIDATION_ERRORS?: string;
      MAX_QUERY_LINES?: string;
      MAX_SAME_NAME_PAIRS?: string;
      MAX_ALIASES?: string;
      MAX_QUERY_VARIABLES_LENGTH?: string;
      MAX_ADDRESS_LENGTH?: string;
      MAX_SKIP?: string;

      PORT?: string;
      HOST?: string;

      TS_NODE_DEV: string;

      TX_ORDERING: "timestamp" | "inclusionHeight_timestamp";
    }
  }
}

// convert it into a module by adding an empty export statement.
export {};
