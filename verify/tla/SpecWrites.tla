----------------------------- MODULE SpecWrites -----------------------------
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Clients, MaxAsks, Serialised, OutsideAtAnyTime

Values == {"a", "b", "c"}

VARIABLES
  disk,
  views,
  asked,
  reqBase,
  reqContent,
  stage,
  okAtCheck,
  queue,
  lost,
  refused

vars == <<disk, views, asked, reqBase, reqContent, stage, okAtCheck, queue, lost, refused>>

Checking == {c \in Clients : stage[c] = "checking"}

Init ==
  /\ disk = "a"
  /\ views = [c \in Clients |-> "a"]
  /\ asked = [c \in Clients |-> 0]
  /\ reqBase = [c \in Clients |-> "a"]
  /\ reqContent = [c \in Clients |-> "a"]
  /\ stage = [c \in Clients |-> "none"]
  /\ okAtCheck = [c \in Clients |-> FALSE]
  /\ queue = <<>>
  /\ lost = FALSE
  /\ refused = FALSE

Ask(c, v) ==
  /\ stage[c] = "none"
  /\ asked[c] < MaxAsks
  /\ stage' = [stage EXCEPT ![c] = "queued"]
  /\ reqBase' = [reqBase EXCEPT ![c] = views[c]]
  /\ reqContent' = [reqContent EXCEPT ![c] = v]
  /\ asked' = [asked EXCEPT ![c] = @ + 1]
  /\ queue' = Append(queue, c)
  /\ UNCHANGED <<disk, views, okAtCheck, lost, refused>>

Begin ==
  /\ queue # <<>>
  /\ LET c == Head(queue) IN
       /\ stage[c] = "queued"
       /\ (Serialised => Cardinality(Checking) = 0)
       /\ stage' = [stage EXCEPT ![c] = "checking"]
       /\ okAtCheck' = [okAtCheck EXCEPT ![c] = (reqBase[c] = disk)]
  /\ queue' = Tail(queue)
  /\ UNCHANGED <<disk, views, asked, reqBase, reqContent, lost, refused>>

Finish(c) ==
  /\ stage[c] = "checking"
  /\ IF okAtCheck[c]
     THEN
       /\ lost' = (lost \/ disk # reqBase[c])
       /\ disk' = reqContent[c]
       /\ views' = [views EXCEPT ![c] = reqContent[c]]
       /\ refused' = refused
     ELSE
       /\ refused' = TRUE
       /\ views' = [views EXCEPT ![c] = disk]
       /\ UNCHANGED <<disk, lost>>
  /\ stage' = [stage EXCEPT ![c] = "none"]
  /\ UNCHANGED <<asked, reqBase, reqContent, queue, okAtCheck>>

Outside ==
  /\ disk' \in Values \ {disk}
  /\ (OutsideAtAnyTime \/ Cardinality(Checking) = 0)
  /\ UNCHANGED <<views, asked, reqBase, reqContent, stage, okAtCheck, queue, lost, refused>>

Settle ==
  /\ Cardinality(Checking) = 0
  /\ queue = <<>>
  /\ UNCHANGED vars

Next ==
  \/ \E c \in Clients, v \in Values : Ask(c, v)
  \/ Begin
  \/ \E c \in Clients : Finish(c)
  \/ Outside
  \/ Settle

Spec == Init /\ [][Next]_vars /\ WF_vars(Begin) /\ WF_vars(\E c \in Clients : Finish(c))

OneAtATime == Serialised => Cardinality(Checking) <= 1

NoLostUpdate == lost = FALSE

EveryAskIsServed == <>[](\A c \in Clients : asked[c] = MaxAsks => stage[c] = "none")

=============================================================================
