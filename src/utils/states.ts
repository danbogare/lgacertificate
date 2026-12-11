import statesData from "../data/states.json";

const statesByName = statesData as Record<string, string[]>;

// Officials and signatories are only onboarded for Ogun LGAs
export const HOME_STATE = "Ogun";

// Applications are only open to indigenes of this LGA for now
export const APPLICATION_LGA = "Obafemi-Owode";

export const getStates = (): string[] => Object.keys(statesByName);

export const getLgas = (state: string): string[] | undefined => statesByName[state];

export const isValidState = (state: string): boolean => Object.hasOwn(statesByName, state);

export const isValidLga = (state: string, lga: string): boolean => getLgas(state)?.includes(lga) ?? false;

// Fail at boot rather than saving applications under an LGA name the rest of the app doesn't know
if (!isValidLga(HOME_STATE, APPLICATION_LGA)) {
  throw new Error(`APPLICATION_LGA "${APPLICATION_LGA}" is not an LGA of ${HOME_STATE} in data/states.json`);
}
