"use client"

import { createContext, useContext } from "react"

// The server chooses one identity provider. Client hints never grant permissions.
export const NeonMode = createContext(false)
export const useNativeNeon = () => useContext(NeonMode)
