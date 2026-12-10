"use client"

import type React from "react"

import { useCallback, useEffect, useState } from "react"
import { bridgeStatusView } from "@/lib/osiris/bridge-status"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Badge } from "@/components/ui/badge"
import {
  CheckCircle2,
  Smartphone,
  Cpu,
  Key,
  Wifi,
  Shield,
  Zap,
  ChevronRight,
  ChevronLeft,
  Eye,
  EyeOff,
  RefreshCw,
  AlertCircle,
} from "lucide-react"

// OSIRIS Provenance Standard (SYS-024 compliant; unmeasured constants removed)
const PROVENANCE_TAG = "RFC 8785 JCS · SYS-024"

interface SetupStep {
  id: string
  title: string
  description: string
  icon: React.ReactNode
  completed: boolean
}

export default function SetupPage() {
  const [currentStep, setCurrentStep] = useState(0)
  const [showApiKey, setShowApiKey] = useState(false)
  const [isScanning, setIsScanning] = useState(false)
  const [deviceFound, setDeviceFound] = useState(false)
  const [connectionStatus, setConnectionStatus] = useState<"idle" | "connecting" | "connected" | "error">("idle")
  const [bridgeError, setBridgeError] = useState<{ error_code: string; message: string } | null>(null)

  const [formData, setFormData] = useState({
    email: "",
    password: "",
    confirmPassword: "",
    organizationName: "",
    deviceName: "",
    connectionType: "bluetooth" as "bluetooth" | "adb" | "network",
  })

  const [steps, setSteps] = useState<SetupStep[]>([
    {
      id: "account",
      title: "Create Account",
      description: "Set up your DNA-Lang credentials",
      icon: <Key className="h-5 w-5" />,
      completed: false,
    },
    {
      id: "organization",
      title: "Organization",
      description: "Configure your organization",
      icon: <Shield className="h-5 w-5" />,
      completed: false,
    },
    {
      id: "quantum",
      title: "IBM Quantum",
      description: "Token is not stored",
      icon: <Cpu className="h-5 w-5" />,
      completed: false,
    },
    {
      id: "android",
      title: "Android Bridge",
      description: "Set up device connection",
      icon: <Smartphone className="h-5 w-5" />,
      completed: false,
    },
    {
      id: "complete",
      title: "Complete",
      description: "Finalize your setup",
      icon: <Zap className="h-5 w-5" />,
      completed: false,
    },
  ])

  const progress = (currentStep / (steps.length - 1)) * 100

  const refreshBridgeStatus = useCallback(async () => {
    setIsScanning(true)
    setConnectionStatus("connecting")
    try {
      const res = await fetch("/api/quantum-bridge/status", { cache: "no-store" })
      let payload: unknown = null
      try {
        payload = await res.json()
      } catch {
        payload = null
      }
      const view = bridgeStatusView(res.status, payload)
      setDeviceFound(Boolean(view.deviceName))
      setFormData((prev) => ({ ...prev, deviceName: view.deviceName ?? "" }))
      setConnectionStatus(view.connected ? "connected" : "error")
      setBridgeError(view.refusal)
    } catch {
      setDeviceFound(false)
      setFormData((prev) => ({ ...prev, deviceName: "" }))
      setConnectionStatus("error")
      setBridgeError({ error_code: "BACKEND_REQUIRED", message: "Quantum bridge status could not be read." })
    } finally {
      setIsScanning(false)
    }
  }, [])

  useEffect(() => {
    if (currentStep !== 3) return
    void refreshBridgeStatus()
  }, [currentStep, refreshBridgeStatus])

  const handleNextStep = () => {
    if (currentStep < steps.length - 1) {
      setSteps((prev) =>
        prev.map((step, index) => {
          if (index !== currentStep) return step
          if (index === 2) return step
          if (index === 3) {
            return {
              ...step,
              completed: connectionStatus === "connected" && deviceFound && formData.deviceName.length > 0,
            }
          }
          return { ...step, completed: true }
        }),
      )
      setCurrentStep(currentStep + 1)
    }
  }

  const handlePrevStep = () => {
    if (currentStep > 0) {
      setCurrentStep(currentStep - 1)
    }
  }

  const validateCurrentStep = (): boolean => {
    switch (currentStep) {
      case 0:
        return (
          formData.email.length > 0 && formData.password.length >= 8 && formData.password === formData.confirmPassword
        )
      case 1:
        return formData.organizationName.length > 0
      case 2:
        return true
      case 3:
        return true
      default:
        return true
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="container max-w-4xl mx-auto py-8 px-4">
        {/* Header */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2 mb-4">
            <span className="text-2xl font-mono font-bold text-primary">dna::{"}{"}::lang</span>
            <Badge variant="outline" className="font-mono text-xs">
              v1.0.0-ΛΦ
            </Badge>
          </div>
          <h1 className="text-3xl font-bold mb-2">Quantum Agent Lab Setup</h1>
          <p className="text-muted-foreground">Configure your quantum computing environment</p>
          <p className="text-xs font-mono text-muted-foreground mt-1">{PROVENANCE_TAG}</p>
        </div>

        {/* Progress */}
        <div className="mb-8">
          <div className="flex justify-between mb-2">
            {steps.map((step, index) => (
              <div
                key={step.id}
                className={`flex flex-col items-center ${index <= currentStep ? "text-primary" : "text-muted-foreground"}`}
              >
                <div
                  className={`w-10 h-10 rounded-full flex items-center justify-center border-2 transition-colors ${
                    step.completed
                      ? "bg-primary border-primary text-primary-foreground"
                      : index === currentStep
                        ? "border-primary"
                        : "border-muted"
                  }`}
                >
                  {step.completed ? <CheckCircle2 className="h-5 w-5" /> : step.icon}
                </div>
                <span className="text-xs mt-1 hidden sm:block">{step.title}</span>
              </div>
            ))}
          </div>
          <Progress value={progress} className="h-2" />
        </div>

        {/* Step Content */}
        <Card className="border-border/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {steps[currentStep].icon}
              {steps[currentStep].title}
            </CardTitle>
            <CardDescription>{steps[currentStep].description}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            {/* Step 0: Account Creation */}
            {currentStep === 0 && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="email">Email Address</Label>
                  <Input
                    id="email"
                    type="email"
                    placeholder="you@example.com"
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="password">Password</Label>
                  <div className="relative">
                    <Input
                      id="password"
                      type={showApiKey ? "text" : "password"}
                      placeholder="Minimum 8 characters"
                      value={formData.password}
                      onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="absolute right-2 top-1/2 -translate-y-1/2 h-8 w-8"
                      onClick={() => setShowApiKey(!showApiKey)}
                    >
                      {showApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </Button>
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="confirmPassword">Confirm Password</Label>
                  <Input
                    id="confirmPassword"
                    type="password"
                    placeholder="Confirm your password"
                    value={formData.confirmPassword}
                    onChange={(e) => setFormData({ ...formData, confirmPassword: e.target.value })}
                  />
                  {formData.confirmPassword && formData.password !== formData.confirmPassword && (
                    <p className="text-sm text-destructive flex items-center gap-1">
                      <AlertCircle className="h-3 w-3" /> Passwords do not match
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Step 1: Organization */}
            {currentStep === 1 && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="org">Organization Name</Label>
                  <Input
                    id="org"
                    placeholder="Agile Defense Systems LLC"
                    value={formData.organizationName}
                    onChange={(e) => setFormData({ ...formData, organizationName: e.target.value })}
                  />
                </div>
                <div className="p-4 bg-muted/50 rounded-lg space-y-2">
                  <h4 className="font-medium flex items-center gap-2">
                    <Shield className="h-4 w-4 text-primary" />
                    Security & Compliance
                  </h4>
                  <ul className="text-sm text-muted-foreground space-y-1">
                    <li className="flex items-center gap-2">
                      <CheckCircle2 className="h-3 w-3 text-green-500" /> DFARS 15.6 Compliant
                    </li>
                    <li className="flex items-center gap-2">
                      <CheckCircle2 className="h-3 w-3 text-green-500" /> Zero-Trust Architecture
                    </li>
                    <li className="flex items-center gap-2">
                      <CheckCircle2 className="h-3 w-3 text-green-500" /> Phase Conjugate Encryption
                    </li>
                  </ul>
                </div>
              </div>
            )}

            {/* Step 2: IBM Quantum */}
            {currentStep === 2 && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="ibmToken">IBM Quantum API Token</Label>
                  <Input
                    id="ibmToken"
                    type="password"
                    value=""
                    disabled
                    readOnly
                    placeholder="Not stored"
                    aria-describedby="ibm-token-note"
                  />
                  <p id="ibm-token-note" className="text-xs text-muted-foreground">
                    This form has no local config endpoint. An IBM Quantum token is not stored.
                  </p>
                </div>
              </div>
            )}

            {/* Step 3: Android Bridge */}
            {currentStep === 3 && (
              <div className="space-y-4">
                <div className="p-4 border border-dashed rounded-lg text-center space-y-3">
                  {formData.deviceName ? (
                    <>
                      <Smartphone className="h-12 w-12 mx-auto text-primary" />
                      <p className="font-medium">{formData.deviceName}</p>
                    </>
                  ) : (
                    <>
                      <Wifi className="h-12 w-12 mx-auto text-muted-foreground" />
                      <p className="text-sm text-muted-foreground">No device reported</p>
                    </>
                  )}
                  {connectionStatus === "connected" ? (
                    <p className="text-xs text-muted-foreground flex items-center justify-center gap-1">
                      <CheckCircle2 className="h-3 w-3" /> Connected
                    </p>
                  ) : bridgeError ? (
                    <p className="text-sm text-destructive flex items-center justify-center gap-1">
                      <AlertCircle className="h-3 w-3" />
                      {bridgeError.error_code}: {bridgeError.message}
                    </p>
                  ) : null}
                  <Button onClick={() => void refreshBridgeStatus()} disabled={isScanning}>
                    {isScanning ? (
                      <>
                        <RefreshCw className="h-4 w-4 mr-2 animate-spin" /> Checking status...
                      </>
                    ) : (
                      "Check bridge status"
                    )}
                  </Button>
                </div>
                <Tabs
                  value={formData.connectionType}
                  onValueChange={(v) => {
                    if (v === "bluetooth" || v === "adb" || v === "network") {
                      setFormData((prev) => ({ ...prev, connectionType: v }))
                    }
                  }}
                >
                  <TabsList className="grid w-full grid-cols-3">
                    <TabsTrigger value="bluetooth">Bluetooth</TabsTrigger>
                    <TabsTrigger value="adb">ADB/USB</TabsTrigger>
                    <TabsTrigger value="network">Network</TabsTrigger>
                  </TabsList>
                  <TabsContent value="bluetooth" className="space-y-4">
                    <p className="text-sm text-muted-foreground">
                      This form does not scan for devices. The name above comes only from quantum bridge status.
                    </p>
                  </TabsContent>
                  <TabsContent value="adb" className="space-y-4">
                    <div className="p-4 bg-muted/50 rounded-lg">
                      <p className="text-sm font-mono mb-2">ADB is not driven from this page.</p>
                      <p className="text-xs text-muted-foreground">A device appears here only when status names one.</p>
                    </div>
                  </TabsContent>
                  <TabsContent value="network" className="space-y-4">
                    <p className="text-sm text-muted-foreground">
                      A network address typed here is not saved and does not mark a device connected.
                    </p>
                  </TabsContent>
                </Tabs>
              </div>
            )}

            {/* Step 4: Complete */}
            {currentStep === 4 && (
              <div className="text-center space-y-6">
                <div className="w-20 h-20 rounded-full bg-primary/10 flex items-center justify-center mx-auto">
                  {connectionStatus === "connected" && formData.deviceName ? (
                    <CheckCircle2 className="h-10 w-10 text-primary" />
                  ) : (
                    <AlertCircle className="h-10 w-10 text-destructive" />
                  )}
                </div>
                <div>
                  <h3 className="text-xl font-bold mb-2">Setup form finished</h3>
                  <p className="text-muted-foreground">
                    The IBM Quantum token was not stored. The Android bridge shows only what status reported.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-4 text-left">
                  <div className="p-3 bg-muted/50 rounded-lg">
                    <p className="text-xs text-muted-foreground">Organization</p>
                    <p className="font-medium">{formData.organizationName || "Not set"}</p>
                  </div>
                  <div className="p-3 bg-muted/50 rounded-lg">
                    <p className="text-xs text-muted-foreground">Android Bridge</p>
                    <p className="font-medium">{formData.deviceName || "Not connected"}</p>
                    {bridgeError && (
                      <p className="text-xs text-destructive mt-1">
                        {bridgeError.error_code}: {bridgeError.message}
                      </p>
                    )}
                  </div>
                </div>
                <Button className="w-full" size="lg" onClick={() => (window.location.href = "/workspace")}>
                  Open Quantum Agent Lab Workspace
                  <ChevronRight className="h-4 w-4 ml-2" />
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Navigation */}
        {currentStep < 4 && (
          <div className="flex justify-between mt-6">
            <Button variant="outline" onClick={handlePrevStep} disabled={currentStep === 0}>
              <ChevronLeft className="h-4 w-4 mr-2" />
              Previous
            </Button>
            <Button onClick={handleNextStep} disabled={!validateCurrentStep()}>
              {currentStep === 3 ? "Complete Setup" : "Continue"}
              <ChevronRight className="h-4 w-4 ml-2" />
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
