import { createContext, useContext } from 'react';
import { useParams } from 'react-router-dom';
import { useDocumentClient } from '@ui/hooks/useDocumentClient.js';

const StrictModeContext = createContext(null);

/**
 * Hands the editor tabs the open document's own client, in strict mode
 * (`useDocumentClient`).
 */
export const StrictModeProvider = ({ children }) => {
  const { documentId } = useParams();
  const documentClient = useDocumentClient(documentId);
  return <StrictModeContext.Provider value={documentClient}>{children}</StrictModeContext.Provider>;
};

/**
 * Hook to access the strict mode client.
 */
export const useStrictClient = () => {
  const strictClient = useContext(StrictModeContext);
  return strictClient;
};
